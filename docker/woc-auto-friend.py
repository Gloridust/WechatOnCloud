#!/usr/bin/env python3
# 云微 · 微信实例内自动通过好友 / 自动欢迎 / 关键词拉群守护进程
#
# 由面板经 docker exec 按需拉起（仅在开启 autoFriend 的实例里运行），以 abc 身份连接 X 桌面。
# 不修改微信客户端、不接协议：通过 AT-SPI 读 Qt 无障碍树 + xdotool/xclip 模拟键鼠。
#
# 用法：
#   woc-auto-friend.py --probe        打印当前 AT-SPI 控件树（用于现场校准名称/角色）
#   woc-auto-friend.py --check-login  输出 {"loggedIn": true/false, "reason": "..."}
#   woc-auto-friend.py                常驻守护（读 /config/.woc-state/auto-friend.json）
#
# 边界（架构守则 R3）：状态文件里各去重集合均有上限，日志超过 256KB 自动截断，不留截图文件。

import argparse
import hashlib
import json
import os
import re
import signal
import subprocess
import sys
import time
from datetime import date

STATE_DIR = os.environ.get("WOC_STATE_DIR", "/config/.woc-state")
CONFIG_FILE = os.path.join(STATE_DIR, "auto-friend.json")
STATE_FILE = os.path.join(STATE_DIR, "auto-friend-state.json")
LOG_FILE = os.path.join(STATE_DIR, "auto-friend.log")
MAX_LOG_BYTES = 256 * 1024
LIMITS = {"accepted": 500, "welcomed": 500, "seenMessages": 1500, "invited": 1000}
POLL_SEC = 3
MAX_FAIL_STREAK = 3
FAIL_PAUSE_SEC = 60

STOP = False
gi = None
Atspi = None


def log(msg):
    line = "[auto-friend %s] %s" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg)
    print(line, flush=True)
    try:
        os.makedirs(STATE_DIR, exist_ok=True)
        size = os.path.getsize(LOG_FILE) if os.path.exists(LOG_FILE) else 0
        if size > MAX_LOG_BYTES:
            with open(LOG_FILE, "rb") as f:
                f.seek(size - MAX_LOG_BYTES // 2)
                tail = f.read()
            first_nl = tail.find(b"\n")
            tail = tail[first_nl + 1:] if first_nl >= 0 else tail
            with open(LOG_FILE, "wb") as f:
                f.write(tail)
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


def init_atspi():
    global gi, Atspi
    if Atspi is not None:
        return True
    try:
        import gi as _gi
        _gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi as _Atspi
        gi, Atspi = _gi, _Atspi
        Atspi.get_desktop(0)
        return True
    except Exception as e:
        log("AT-SPI 不可用：%s（请确认镜像含 python3-gi / gir1.2-atspi-2.0，且微信以 QT_ACCESSIBILITY=1 启动）" % e)
        return False


def sh(cmd, timeout=8):
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return p.returncode, p.stdout.strip(), p.stderr.strip()
    except Exception as e:
        return -1, "", str(e)


def xdo(*args):
    return sh(["xdotool", *[str(a) for a in args]])


def visible_wechat_windows():
    """返回 [(wid, width, height)]，兜底判断登录窗口大小。"""
    rc, out, _ = xdo("search", "--onlyvisible", "--name", "微信")
    wins = []
    for wid in out.split():
        rc2, geo, _ = xdo("getwindowgeometry", "--shell", wid)
        if rc2 != 0:
            continue
        kv = dict(l.split("=", 1) for l in geo.splitlines() if "=" in l)
        try:
            wins.append((wid, int(kv.get("WIDTH", 0)), int(kv.get("HEIGHT", 0))))
        except ValueError:
            pass
    return wins


def walk(node, max_nodes=4000, depth=0):
    """遍历 AT-SPI 树，产出 (node, name, role, showing)。"""
    if node is None or depth > 18:
        return
    seen = set()
    stack = [(node, 0)]
    count = 0
    while stack and count < max_nodes:
        cur, d = stack.pop()
        try:
            key = cur.get_path() if hasattr(cur, "get_path") else id(cur)
        except Exception:
            key = id(cur)
        if key in seen:
            continue
        seen.add(key)
        count += 1
        try:
            name = (cur.get_name() or "").strip()
            role = (cur.get_role_name() or "").strip()
            st = cur.get_state_set()
            showing = bool(st and st.contains(Atspi.StateType.SHOWING))
        except Exception:
            continue
        yield cur, name, role, showing
        try:
            n = cur.get_child_count()
            for i in range(n - 1, -1, -1):
                stack.append((cur.get_child_at_index(i), d + 1))
        except Exception:
            pass


def desktop_apps():
    try:
        d = Atspi.get_desktop(0)
        return [d.get_child_at_index(i) for i in range(d.get_child_count())]
    except Exception:
        return []


def wechat_app():
    for app in desktop_apps():
        try:
            n = (app.get_name() or "").lower()
            if "wechat" in n or "weixin" in n or "微信" in n:
                return app
        except Exception:
            continue
    return None


def all_nodes(root=None):
    apps = [root] if root is not None else desktop_apps()
    for app in apps:
        yield from walk(app)


def showing_nodes(root=None):
    for node, name, role, showing in all_nodes(root):
        if showing and name:
            yield node, name, role


def extents(node):
    try:
        r = node.queryComponent().get_extents(Atspi.CoordType.SCREEN)
        if r and len(r) == 4:
            return int(r[0]), int(r[1]), int(r[2]), int(r[3])
    except Exception:
        pass
    return None


def activate(node, name=""):
    """优先 AT-SPI action，失败退回到控件中心点击。返回是否执行过动作。"""
    try:
        act = node.queryAction()
        if act and act.get_n_actions() > 0:
            fn = getattr(act, "do_action", None) or getattr(act, "doAction", None)
            if fn and fn(0):
                return True
    except Exception:
        pass
    box = extents(node)
    if box and box[2] > 0 and box[3] > 0:
        x, y, w, h = box
        if w > 800 and h > 500:
            # 别把整个窗口当成按钮盲点
            return False
        xdo("mousemove", "--sync", x + w // 2, y + h // 2, "click", "1")
        log("点击控件「%s」(%d,%d %dx%d)" % (name[:30], x, y, w, h))
        return True
    return False


def node_text(node):
    try:
        t = node.queryText()
        if t:
            s = t.get_text(0, -1)
            if s:
                return s.strip()
    except Exception:
        pass
    return ""


def check_login():
    """返回 (logged_in: bool, reason: str)。保守策略：不确定按未登录（红点）处理。"""
    if not init_atspi():
        wins = visible_wechat_windows()
        ok = any(w >= 800 and h >= 600 for _, w, h in wins)
        return ok, "AT-SPI 不可用，按窗口尺寸兜底判断" if ok else "未找到已登录微信窗口"

    app = wechat_app()
    if app is None:
        return False, "未找到微信进程的无障碍树"

    names = [name for _, name, _ in showing_nodes(app)]
    joined = " | ".join(names)
    login_markers = ["进入微信", "扫码登录", "登录微信", "使用手机扫码登录", "切换账号"]
    for m in login_markers:
        if m in joined:
            return False, "检测到登录页标记：%s" % m
    main_markers = ["文件传输助手", "通讯录", "聊天", "订阅号", "微信团队"]
    for m in main_markers:
        if m in joined:
            return True, "检测到主界面标记：%s" % m
    wins = visible_wechat_windows()
    if not wins:
        return False, "没有可见的微信窗口"
    if any(w >= 900 and h >= 600 for _, w, h in wins):
        return True, "微信主窗口已展开且无登录页标记"
    return False, "微信窗口可能为扫码页（尺寸偏小且无主界面标记）"


def probe():
    init_atspi()
    print("=== 可见微信窗口 ===")
    for wid, w, h in visible_wechat_windows():
        print("window %s: %dx%d" % (wid, w, h))
    app = wechat_app()
    print("=== 微信 AT-SPI 应用 === %s" % (app.get_name() if app else "(未找到)"))
    if app:
        for node, name, role, showing in walk(app):
            if showing and name:
                box = extents(node)
                print("[%s] %s | text=%s | ext=%s" % (role, name[:60], node_text(node)[:60], box))
    print("=== 登录态 ===")
    print(json.dumps(dict(zip(["loggedIn", "reason"], check_login())), ensure_ascii=False))


def read_config():
    try:
        with open(CONFIG_FILE, "r", encoding="utf-8") as f:
            c = json.load(f)
        if isinstance(c, dict):
            return c
    except Exception:
        pass
    return {}


def read_state():
    base = {"accepted": [], "welcomed": [], "seenMessages": [], "invited": [],
            "today": date.today().isoformat(), "todayCount": 0, "lastAcceptAt": 0, "lastActionAt": 0,
            "scanOffset": 0}
    try:
        with open(STATE_FILE, "r", encoding="utf-8") as f:
            s = json.load(f)
        if isinstance(s, dict):
            base.update(s)
    except Exception:
        pass
    if base.get("today") != date.today().isoformat():
        base["today"] = date.today().isoformat()
        base["todayCount"] = 0
    for k, cap in LIMITS.items():
        v = base.get(k)
        base[k] = v[-cap:] if isinstance(v, list) else []
    return base


def write_state(state):
    try:
        os.makedirs(STATE_DIR, exist_ok=True)
        tmp = STATE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(state, f, ensure_ascii=False)
        os.replace(tmp, STATE_FILE)
    except Exception as e:
        log("写状态文件失败：%s" % e)


def sha(s):
    return hashlib.sha256(s.encode("utf-8")).hexdigest()[:24]


def find_node(root, predicate, showing=True):
    for node, name, role, is_showing in walk(root):
        if showing and not is_showing:
            continue
        if predicate(name, role, node):
            return node, name, role
    return None, "", ""


def paste_text(text):
    rc, old, _ = sh(["xclip", "-selection", "clipboard", "-o"], timeout=2)
    saved = old if rc == 0 else None
    p = subprocess.Popen(["xclip", "-selection", "clipboard"], stdin=subprocess.PIPE)
    try:
        p.communicate(text.encode("utf-8"), timeout=3)
    except Exception:
        p.kill()
        return False
    xdo("key", "ctrl+v")
    time.sleep(0.3)
    if saved is not None:
        p2 = subprocess.Popen(["xclip", "-selection", "clipboard"], stdin=subprocess.PIPE)
        try:
            p2.communicate(saved.encode("utf-8"), timeout=3)
        except Exception:
            p2.kill()
    return True


def send_message(text):
    """在当前聊天窗口输入框发送文本。"""
    app = wechat_app()
    if app is None:
        return False
    node, name, role = find_node(
        app,
        lambda n, r, _: r in ("entry", "text", "editable text") and ("输入" in n or "发送" in n or n == ""),
    )
    if node is None:
        node, name, role = find_node(app, lambda n, r, _: r in ("entry", "editable text"))
    if node is None:
        return False
    box = extents(node)
    if box:
        xdo("mousemove", "--sync", box[0] + box[2] // 2, box[1] + box[3] // 2, "click", "1")
    time.sleep(0.2)
    paste_text(text)
    xdo("key", "Return")
    log("已发送消息：%s" % text[:60])
    return True


def open_by_name(target, exact=True):
    """通过微信搜索框定位会话/群聊并打开。"""
    app = wechat_app()
    if app is None:
        return False
    search, _, _ = find_node(app, lambda n, r, _: ("搜索" in n or "search" in n.lower()) and r in ("entry", "text", "push button"))
    if search is None:
        search, _, _ = find_node(app, lambda n, r, _: r in ("entry", "editable text"))
    if search is None:
        log("找不到微信搜索框")
        return False
    box = extents(search)
    if box:
        xdo("mousemove", "--sync", box[0] + box[2] // 2, box[1] + box[3] // 2, "click", "1")
    time.sleep(0.2)
    xdo("key", "ctrl+a")
    paste_text(target)
    time.sleep(0.8)
    # 搜索结果里精确匹配 target 的条目
    def hit(n, r, _):
        return (n == target if exact else target in n) and r in ("list item", "table cell", "push button", "label", "text")
    result, rname, _ = find_node(app, hit)
    if result is None:
        log("搜索「%s」未找到精确匹配项" % target)
        xdo("key", "Escape")
        return False
    return activate(result, rname)


def accept_one_friend(state, cfg):
    """处理「新的朋友」列表里的第一条待通过申请，返回通过的好友名（或 None）。"""
    app = wechat_app()
    if app is None:
        return None
    entry, ename, _ = find_node(app, lambda n, r, _: n == "新的朋友" or "新的朋友" in n)
    if entry is None:
        return None
    if not activate(entry, ename):
        return None
    time.sleep(0.8)
    # 在申请列表里找「接受」按钮，并从同一行取昵称
    btn, _, _ = find_node(app, lambda n, r, _: n in ("接受", "添加", "通过"))
    if btn is None:
        xdo("key", "Escape")
        return None
    friend = extract_row_name(btn)
    if not activate(btn, "接受"):
        xdo("key", "Escape")
        return None
    log("已通过好友申请：%s" % (friend or "(未读到昵称)"))
    time.sleep(0.5)
    xdo("key", "Escape")
    return friend or "新好友"


def extract_row_name(node):
    """从按钮向上找父容器，取该行第一个非按钮文字作为好友昵称。"""
    cur = node
    skip = {"接受", "添加", "通过", "忽略", "已添加", "等待验证"}
    for _ in range(4):
        try:
            cur = cur.get_parent()
        except Exception:
            return ""
        if cur is None:
            return ""
        texts = [node_text(n) or name for n, name, role, show in walk(cur) if show and name and role not in ("push button", "toggle button")]
        for t in texts:
            if t and t not in skip and len(t) <= 40:
                return t
    return ""


def current_chat_texts():
    """读取当前会话中可见的消息文本（排除按钮与菜单名）。"""
    app = wechat_app()
    if app is None:
        return []
    skip_roles = ("push button", "toggle button", "menu item", "menu", "page tab", "scroll bar", "frame", "filler")
    out = []
    seen = set()
    for node, name, role, showing in walk(app):
        if not showing or role in skip_roles or not name:
            continue
        t = node_text(node) or name
        t = t.strip()
        if t and t not in seen and len(t) <= 500:
            seen.add(t)
            out.append(t)
    return out


def invite_to_group(friend, group):
    if not open_by_name(group, exact=True):
        log("拉群失败：找不到群「%s」" % group)
        return False
    app = wechat_app()
    if app is None:
        return False
    more, mname, _ = find_node(app, lambda n, r, _: n in ("聊天信息", "更多", "...", "···") and r in ("push button", "toggle button"))
    if more is None:
        log("拉群失败：找不到群设置按钮（%s）" % group)
        return False
    if not activate(more, mname):
        return False
    time.sleep(0.6)
    plus, pname, _ = find_node(app, lambda n, r, _: n in ("+", "添加", "添加成员") and r in ("push button", "toggle button"))
    if plus is None:
        log("拉群失败：找不到添加成员按钮（%s）" % group)
        return False
    if not activate(plus, pname):
        return False
    time.sleep(0.6)
    # 在选人页搜索该好友并勾选
    search, _, _ = find_node(app, lambda n, r, _: r in ("entry", "editable text"))
    if search is not None:
        box = extents(search)
        if box:
            xdo("mousemove", "--sync", box[0] + box[2] // 2, box[1] + box[3] // 2, "click", "1")
        xdo("key", "ctrl+a")
        paste_text(friend)
        time.sleep(0.6)
    contact, cname, _ = find_node(app, lambda n, r, _: n == friend and r in ("list item", "table cell", "check box", "label"))
    if contact is None:
        log("拉群失败：选人页找不到「%s」" % friend)
        xdo("key", "Escape")
        return False
    if not activate(contact, cname):
        xdo("key", "Escape")
        return False
    time.sleep(0.3)
    ok_btn, oname, _ = find_node(app, lambda n, r, _: n in ("确定", "完成", "添加") and r in ("push button", "toggle button"))
    if ok_btn is None or not activate(ok_btn, oname):
        log("拉群失败：找不到确定按钮（%s → %s）" % (friend, group))
        xdo("key", "Escape")
        return False
    log("已将「%s」拉入群「%s」" % (friend, group))
    xdo("key", "Escape")
    return True


def build_keyword_map(cfg):
    """支持 [{"keyword":"A","group":"G"}, ...] 以及旧写法 {"A":"G"}。"""
    km = {}
    items = cfg.get("keywordGroups") or []
    if isinstance(items, list):
        for it in items:
            if isinstance(it, dict):
                k = str(it.get("keyword") or "").strip()
                g = str(it.get("group") or "").strip()
                if k and g:
                    km[k] = g
    elif isinstance(items, dict):
        for k, g in items.items():
            if str(k).strip() and str(g).strip():
                km[str(k).strip()] = str(g).strip()
    return km


def step(state, cfg):
    """执行一轮自动化，返回是否执行了动作。"""
    interval = max(10, int(cfg.get("intervalSec") or 60))
    daily = max(0, int(cfg.get("dailyLimit") or 50))
    now = time.time()
    if state["todayCount"] >= daily:
        return False
    # intervalSec 只约束「通过好友」的节奏；欢迎与关键词拉群用 2s 最小间隔，避免界面操作打架又能及时响应
    if now - state["lastActionAt"] < 2:
        return False

    # 1) 优先处理好友申请
    if now - state["lastAcceptAt"] >= interval:
        friend = accept_one_friend(state, cfg)
        if friend:
            state["lastAcceptAt"] = now
            state["lastActionAt"] = now
            state["todayCount"] += 1
            if friend not in state["accepted"]:
                state["accepted"].append(friend)
                state["accepted"] = state["accepted"][-LIMITS["accepted"]:]
            write_state(state)
            return True

    # 2) 给尚未欢迎的新好友发欢迎语
    welcome = str(cfg.get("welcomeText") or "").strip()
    if welcome:
        for friend in state["accepted"]:
            if friend in state["welcomed"]:
                continue
            if open_by_name(friend, exact=True) and send_message(welcome):
                state["welcomed"].append(friend)
                state["welcomed"] = state["welcomed"][-LIMITS["welcomed"]:]
                state["lastActionAt"] = time.time()
                state["todayCount"] += 1
                write_state(state)
                return True
            break  # 一轮只尝试一个，避免卡在失灵的联系人上

    # 3) 扫描已通过好友的消息，精确匹配关键词
    km = build_keyword_map(cfg)
    if km and state["accepted"]:
        n = len(state["accepted"])
        offset = int(state.get("scanOffset") or 0) % n
        state["scanOffset"] = (offset + 1) % n
        write_state(state)
        # 每轮轮转一个好友，保证「任意时间内任意消息」最终覆盖所有已通过好友
        for friend in state["accepted"][offset:] + state["accepted"][:offset]:
            if not open_by_name(friend, exact=True):
                continue
            time.sleep(0.3)
            for text in current_chat_texts():
                if text in km.values() or text == welcome:
                    continue  # 跳过群名和欢迎语本身
                h = sha(friend + "\x00" + text)
                if h in state["seenMessages"]:
                    continue
                state["seenMessages"].append(h)
                state["seenMessages"] = state["seenMessages"][-LIMITS["seenMessages"]:]
                write_state(state)
                matched_groups = [g for k, g in km.items() if text == k]
                if len(matched_groups) > 1:
                    reply = str(cfg.get("ambiguousReply") or "关键词匹配到多个群，请只发送一个关键词")
                    log("「%s」发送「%s」命中 %d 个群，回复歧义提示" % (friend, text[:30], len(matched_groups)))
                    if send_message(reply):
                        state["lastActionAt"] = time.time()
                        state["todayCount"] += 1
                    return True
                if len(matched_groups) == 1:
                    ih = sha(friend + "\x00" + text + "\x00" + matched_groups[0])
                    if ih in state["invited"]:
                        return False
                    if invite_to_group(friend, matched_groups[0]):
                        state["invited"].append(ih)
                        state["invited"] = state["invited"][-LIMITS["invited"]:]
                        state["lastActionAt"] = time.time()
                        state["todayCount"] += 1
                        write_state(state)
                        return True
                    return False
            break  # 一轮只扫一个好友，降低界面切换频率
    return False


def handle_sig(_signum, _frame):
    global STOP
    STOP = True


def main():
    signal.signal(signal.SIGTERM, handle_sig)
    signal.signal(signal.SIGINT, handle_sig)
    ap = argparse.ArgumentParser()
    ap.add_argument("--probe", action="store_true")
    ap.add_argument("--check-login", action="store_true")
    args = ap.parse_args()
    if args.probe:
        probe()
        return 0
    if args.check_login:
        ok, reason = check_login()
        print(json.dumps({"loggedIn": ok, "reason": reason}, ensure_ascii=False))
        return 0

    log("自动通过好友守护进程启动")
    fails = 0
    while not STOP:
        try:
            cfg = read_config()
            if cfg.get("stop") or not cfg.get("enabled"):
                time.sleep(POLL_SEC)
                continue
            if cfg.get("busy"):
                time.sleep(POLL_SEC)
                continue
            if fails >= MAX_FAIL_STREAK:
                time.sleep(FAIL_PAUSE_SEC)
                fails = 0
                continue
            ok, reason = check_login()
            if not ok:
                log("微信未登录，暂停自动化：%s" % reason)
                time.sleep(5)
                continue
            state = read_state()
            step(state, cfg)
            fails = 0
        except Exception as e:
            fails += 1
            log("本轮异常（%d/%d）：%s" % (fails, MAX_FAIL_STREAK, e))
        time.sleep(POLL_SEC)
    log("自动通过好友守护进程退出")
    return 0


if __name__ == "__main__":
    sys.exit(main())
