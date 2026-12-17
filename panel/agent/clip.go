package main

// 剪贴板：agent 自己当 CLIPBOARD 的主人、自己应答应用的取用请求。
//
// 旧路径每段文字起一个 xclip 进程持有剪贴板，有两个绕不开的毛病：
//   - 超过 ~1MB 的内容 xclip 走 INCR 分段，而 KasmVNC 的 Xvnc 一见剪贴板换主人就来取、却从不把 INCR 收完，
//     xclip 卡在这一个请求上、再也不理别人，应用一按 Ctrl+V 就跟着卡死（#165 #159）；
//   - 每段都要 docker exec 起 sh + xclip + xdotool，几十到上百毫秒，打字时与 VNC 直发的按键互相抢跑。
// 这里每个请求各自独立应答，INCR 按协议逐段推进、长时间没人取就放弃（不会卡住别人），常驻进程也没有启动开销。
//
// 「打字借用剪贴板」的语义与旧路径一致：一轮打字的第一段先把原来的剪贴板存下，最后一段打完 1 秒后若剪贴板
// 仍是我们放进去的字，就把原来的内容放回去；这期间用户自己复制了别的（我们收到 SelectionClear），就不动。

import (
	"bytes"
	"fmt"
	"log"
	"os/exec"
	"sync"
	"time"

	"github.com/jezek/xgb"
	"github.com/jezek/xgb/xproto"
)

const (
	restoreDelay = time.Second // 一轮打字结束多久后归还剪贴板（同旧路径 CLIP_RESTORE_MS）
	maxSaved     = 16 << 20    // 打字前的剪贴板内容超过这么大就不保存、也就不归还
	maxImage     = 64 << 20    // 应用里复制的图片取回本机的上限（同面板 CLIPBOARD_IMAGE_MAX）
	pasteGrace   = 15 * time.Millisecond
	incrIdle     = 15 * time.Second // INCR 分段传输多久没进展就放弃（Xvnc 取了不收完的那种）
)

const (
	kindTyped    = 1 // 打字借用的：一轮打完要归还
	kindPasted   = 2 // 用户有意放进来的（本机文字 / 图片）：留着
	kindRestored = 3 // 归还后的原内容：留着
)

type clipContent struct {
	targets map[xproto.Atom][]byte
	order   []xproto.Atom // TARGETS 里的顺序
}

var textTargets = func() []xproto.Atom { return []xproto.Atom{aUTF8, aTextPlainUTF8, aString, aText, aTextPlain} }

func textContent(b []byte) *clipContent {
	c := &clipContent{targets: map[xproto.Atom][]byte{}}
	for _, a := range textTargets() {
		c.targets[a] = b
		c.order = append(c.order, a)
	}
	return c
}

func singleContent(target xproto.Atom, data []byte) *clipContent {
	return &clipContent{targets: map[xproto.Atom][]byte{target: data}, order: []xproto.Atom{target}}
}

func isTextTarget(a xproto.Atom) bool {
	for _, t := range textTargets() {
		if a == t {
			return true
		}
	}
	return false
}

type transfer struct {
	requestor xproto.Window
	property  xproto.Atom
	typ       xproto.Atom
	data      []byte
	off       int
	last      time.Time
	onDone    func()
}

type tkey struct {
	w xproto.Window
	p xproto.Atom
}

// watch：按下 Ctrl+V 之后等「应用来取了」。Xvnc 自己的同步请求不算（见 serverOwned）。
type watch struct {
	once sync.Once
	ch   chan struct{}
}

func (w *watch) fire() { w.once.Do(func() { close(w.ch) }) }

type clip struct {
	a *agent
	x *xconn

	mu           sync.Mutex
	owned        bool
	cur          *clipContent
	kind         int
	ownTime      xproto.Timestamp
	saved        *clipContent // 一轮打字之前剪贴板里的东西；nil = 没有要归还的
	burst        bool         // 正在一轮打字中（已保存过原内容）
	burstAt      time.Time
	restoreGen   int
	restoreTimer *time.Timer
	transfers    map[tkey]*transfer
	watch        *watch

	readMu sync.Mutex
	readCh chan xgb.Event

	errMu   sync.Mutex
	errLast time.Time
	stop    chan struct{}
}

func newClip(a *agent, x *xconn) *clip {
	c := &clip{a: a, x: x, transfers: map[tkey]*transfer{}, readCh: make(chan xgb.Event, 64), stop: make(chan struct{})}
	go c.janitor()
	return c
}

func (c *clip) shutdown() {
	select {
	case <-c.stop:
	default:
		close(c.stop)
	}
	c.mu.Lock()
	if c.restoreTimer != nil {
		c.restoreTimer.Stop()
	}
	c.restoreGen++
	c.mu.Unlock()
}

// janitor 清理没进展的 INCR 传输：取的一方不收了（Xvnc 就会这样），我们放弃这一个，别的请求照常应答。
func (c *clip) janitor() {
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-c.stop:
			return
		case <-t.C:
		}
		var dropped []*transfer
		c.mu.Lock()
		for k, tr := range c.transfers {
			if time.Since(tr.last) > incrIdle {
				delete(c.transfers, k)
				dropped = append(dropped, tr)
			}
		}
		c.mu.Unlock()
		for _, tr := range dropped {
			log.Printf("剪贴板分段传输 %d/%d 字节后对方不再收取，已放弃（requestor 0x%x）", tr.off, len(tr.data), tr.requestor)
			if tr.onDone != nil {
				tr.onDone()
			}
		}
	}
}

// ---------- 事件循环里的处理（不等回复） ----------

func (c *clip) onXError(err xgb.Error) {
	// 取剪贴板的窗口在我们应答前就没了（BadWindow）之类，属正常；限流记一下便于排查
	c.errMu.Lock()
	defer c.errMu.Unlock()
	if time.Since(c.errLast) > 10*time.Second {
		c.errLast = time.Now()
		log.Printf("X 错误（已忽略）：%v", err)
	}
}

func (c *clip) onSelectionRequest(e xproto.SelectionRequestEvent) {
	prop := e.Property
	if prop == xproto.AtomNone {
		prop = e.Target // ICCCM：老客户端不给属性名，就用 target 名
	}
	notify := func(p xproto.Atom) {
		ev := xproto.SelectionNotifyEvent{Time: e.Time, Requestor: e.Requestor, Selection: e.Selection, Target: e.Target, Property: p}
		xproto.SendEvent(c.x.c, false, e.Requestor, 0, string(ev.Bytes()))
	}
	c.mu.Lock()
	owned, cur, ownTime, w := c.owned, c.cur, c.ownTime, c.watch
	c.mu.Unlock()
	if c.a.verbose {
		log.Printf("取剪贴板：requestor=0x%x target=%s server=%v", e.Requestor, c.x.atomNameCached(e.Target), c.x.serverOwned(e.Requestor))
	}
	if !owned || cur == nil || e.Selection != aClipboard || e.Owner != c.x.win {
		notify(xproto.AtomNone)
		return
	}
	switch e.Target {
	case aTargets:
		list := append([]xproto.Atom{aTargets, aTimestamp}, cur.order...)
		buf := make([]byte, 4*len(list))
		for i, a := range list {
			xgb.Put32(buf[i*4:], uint32(a))
		}
		xproto.ChangeProperty(c.x.c, xproto.PropModeReplace, e.Requestor, prop, aAtom, 32, uint32(len(list)), buf)
		notify(prop)
		return
	case aTimestamp:
		buf := make([]byte, 4)
		xgb.Put32(buf, uint32(ownTime))
		xproto.ChangeProperty(c.x.c, xproto.PropModeReplace, e.Requestor, prop, aInteger, 32, 1, buf)
		notify(prop)
		return
	}
	data, ok := cur.targets[e.Target]
	if !ok {
		notify(xproto.AtomNone)
		return
	}
	typ := e.Target
	if typ == aText {
		typ = aUTF8 // TEXT 由主人自选编码
	}
	app := !c.x.serverOwned(e.Requestor)
	if len(data) <= c.x.maxChunk {
		xproto.ChangeProperty(c.x.c, xproto.PropModeReplace, e.Requestor, prop, typ, 8, uint32(len(data)), data)
		notify(prop)
		if app && w != nil {
			w.fire()
		}
		return
	}
	// INCR：先盯住对方窗口的属性删除事件，再告诉它总长度；它每删一次属性我们就写下一段，最后写一个空段结束。
	xproto.ChangeWindowAttributes(c.x.c, e.Requestor, xproto.CwEventMask, []uint32{xproto.EventMaskPropertyChange})
	t := &transfer{requestor: e.Requestor, property: prop, typ: typ, data: data, last: time.Now()}
	if app && w != nil {
		t.onDone = w.fire
	}
	c.mu.Lock()
	c.transfers[tkey{e.Requestor, prop}] = t
	c.mu.Unlock()
	sz := make([]byte, 4)
	xgb.Put32(sz, uint32(len(data)))
	xproto.ChangeProperty(c.x.c, xproto.PropModeReplace, e.Requestor, prop, aIncr, 32, 1, sz)
	notify(prop)
}

func (c *clip) onPropertyNotify(e xproto.PropertyNotifyEvent) {
	if e.Window == c.x.win {
		if e.Atom == aSel && e.State == xproto.PropertyNewValue {
			select {
			case c.readCh <- e:
			default:
			}
		}
		return
	}
	if e.State != xproto.PropertyDelete {
		return
	}
	k := tkey{e.Window, e.Atom}
	c.mu.Lock()
	t := c.transfers[k]
	if t == nil {
		c.mu.Unlock()
		return
	}
	t.last = time.Now()
	n := len(t.data) - t.off
	if n > c.x.maxChunk {
		n = c.x.maxChunk
	}
	chunk := t.data[t.off : t.off+n]
	t.off += n
	done := n == 0
	others := false
	if done {
		delete(c.transfers, k)
		for k2 := range c.transfers {
			if k2.w == e.Window {
				others = true
				break
			}
		}
	}
	c.mu.Unlock()
	xproto.ChangeProperty(c.x.c, xproto.PropModeReplace, t.requestor, t.property, t.typ, 8, uint32(n), chunk)
	if done {
		if !others {
			xproto.ChangeWindowAttributes(c.x.c, t.requestor, xproto.CwEventMask, []uint32{0})
		}
		if t.onDone != nil {
			t.onDone()
		}
	}
}

func (c *clip) onSelectionClear(e xproto.SelectionClearEvent) {
	if e.Selection != aClipboard {
		return
	}
	// 别人（应用里复制、浏览器剪贴板同步进来……）拿走了剪贴板：我们的内容作废，也不再归还
	c.mu.Lock()
	c.owned, c.cur, c.saved, c.burst = false, nil, nil, false
	c.restoreGen++
	if c.restoreTimer != nil {
		c.restoreTimer.Stop()
	}
	c.mu.Unlock()
}

func (c *clip) onSelectionNotify(e xproto.SelectionNotifyEvent) {
	if e.Requestor != c.x.win {
		return
	}
	select {
	case c.readCh <- e:
	default:
	}
}

// ---------- 执行协程里的操作（可以等回复） ----------

// own 成为剪贴板主人。确认服务器认了才返回。
func (c *clip) own(cc *clipContent, kind int) error {
	ts := c.x.now()
	set := func() {
		c.mu.Lock()
		c.owned, c.cur, c.kind, c.ownTime = true, cc, kind, ts
		c.mu.Unlock()
	}
	set()
	xproto.SetSelectionOwner(c.x.c, c.x.win, aClipboard, ts)
	r, err := xproto.GetSelectionOwner(c.x.c, aClipboard).Reply()
	if err != nil {
		return errCode(codeXUnavailable, "查询剪贴板主人失败：%v", err)
	}
	if r.Owner != c.x.win {
		c.mu.Lock()
		c.owned, c.cur = false, nil
		c.mu.Unlock()
		return errCode(codeXUnavailable, "没能拿到剪贴板（当前主人 0x%x）", r.Owner)
	}
	set() // 期间若有人抢过又被我们拿回（SelectionClear 清掉了状态），以服务器为准再写一次
	return nil
}

// pasteNow 按 Ctrl+V，并等应用来取剪贴板（最多 wait）。返回应用是否取了：没取 = 当前焦点处没有能粘贴的地方
// （比如微信里没选中输入框），文字没进去——转发输入条据此保留文字并提示（#201）。
// 等应用取完再返回，也保证下一段文字换掉剪贴板之前，上一段已经被取走（否则上一次 Ctrl+V 会贴出下一段）。
func (c *clip) pasteNow(wait time.Duration) (bool, error) {
	w := &watch{ch: make(chan struct{})}
	c.mu.Lock()
	c.watch = w
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		if c.watch == w {
			c.watch = nil
		}
		c.mu.Unlock()
	}()
	if err := c.x.combo([]xproto.Keysym{ksControlL}, 'v'); err != nil {
		return false, errCode(codeXUnavailable, "按 Ctrl+V 失败：%v", err)
	}
	select {
	case <-w.ch:
		time.Sleep(pasteGrace)
		return true, nil
	case <-time.After(wait):
		return false, nil
	}
}

func (c *clip) scheduleRestore() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.restoreGen++
	gen := c.restoreGen
	if c.restoreTimer != nil {
		c.restoreTimer.Stop()
	}
	c.restoreTimer = time.AfterFunc(restoreDelay, func() {
		c.a.submit(func() {
			if c.a.clip != c {
				return // X 连接已重建，这份状态作废
			}
			c.mu.Lock()
			cur := gen == c.restoreGen
			c.mu.Unlock()
			if cur {
				c.restoreNow()
			}
		})
	})
}

func (c *clip) cancelRestore() {
	c.mu.Lock()
	c.restoreGen++
	if c.restoreTimer != nil {
		c.restoreTimer.Stop()
	}
	c.mu.Unlock()
}

// restorePending：剪贴板里还是打字借用的字、还没归还
func (c *clip) restorePending() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.owned && c.kind == kindTyped
}

// restoreNow 把打字前的内容放回去。打字前剪贴板是空的 / 取不到，就把刚打的字留着（与旧路径一致）。
func (c *clip) restoreNow() {
	c.mu.Lock()
	if !c.owned || c.kind != kindTyped {
		c.burst = false
		c.mu.Unlock()
		return
	}
	saved := c.saved
	c.saved, c.burst = nil, false
	c.kind = kindRestored
	c.restoreGen++
	c.mu.Unlock()
	if saved == nil {
		return
	}
	if err := c.own(saved, kindRestored); err != nil {
		log.Printf("归还剪贴板失败：%v", err)
	}
}

// beginBurst：一轮打字的第一段，把当前剪贴板存下（之后归还）。
func (c *clip) beginBurst() {
	c.mu.Lock()
	need := !c.burst || time.Since(c.burstAt) > 20*time.Second
	ownedTyped := c.owned && c.kind == kindTyped
	c.mu.Unlock()
	if need && !ownedTyped {
		saved := c.snapshot()
		c.mu.Lock()
		c.saved = saved
		c.mu.Unlock()
	}
	c.mu.Lock()
	c.burst, c.burstAt = true, time.Now()
	c.mu.Unlock()
}

// snapshot 读出当前剪贴板，只存一种最有用的格式（图片 > 文件列表 > 文字），应用私有格式还原不了。
func (c *clip) snapshot() *clipContent {
	c.mu.Lock()
	if c.owned && c.cur != nil {
		cur := c.cur
		c.mu.Unlock()
		return cur // 我们自己就是主人（之前粘进来的内容 / 已归还的内容）：原样记下
	}
	c.mu.Unlock()
	r, err := xproto.GetSelectionOwner(c.x.c, aClipboard).Reply()
	if err != nil || r.Owner == xproto.WindowNone {
		return nil
	}
	offered, err := c.targets(time.Second)
	if err != nil {
		return nil
	}
	for _, t := range []xproto.Atom{aImagePNG, aURIList, aGnomeFiles, aUTF8, aTextPlainUTF8, aTextPlain, aString} {
		if !offered[t] {
			continue
		}
		b, err := c.read(t, 2*time.Second, maxSaved)
		if err != nil {
			if c.a.verbose {
				log.Printf("保存原剪贴板（%s）失败：%v", c.x.atomNameCached(t), err)
			}
			return nil
		}
		if isTextTarget(t) {
			return textContent(b)
		}
		return singleContent(t, b)
	}
	return nil
}

func (c *clip) targets(timeout time.Duration) (map[xproto.Atom]bool, error) {
	data, err := c.read(aTargets, timeout, 64<<10)
	if err != nil {
		return nil, err
	}
	out := map[xproto.Atom]bool{}
	for i := 0; i+4 <= len(data); i += 4 {
		out[xproto.Atom(xgb.Get32(data[i:]))] = true
	}
	return out, nil
}

var (
	errNotOffered  = fmt.Errorf("剪贴板主人不提供这种格式")
	errReadTimeout = fmt.Errorf("剪贴板主人没有响应")
)

// read 以 requestor 身份取剪贴板（支持 INCR），超过 max 字节就放弃。同一时刻只有一个读取（共用一个属性名）。
func (c *clip) read(target xproto.Atom, timeout time.Duration, max int) ([]byte, error) {
	c.readMu.Lock()
	defer c.readMu.Unlock()
	for drained := false; !drained; {
		select {
		case <-c.readCh:
		default:
			drained = true
		}
	}
	deadline := time.Now().Add(timeout)
	xproto.DeleteProperty(c.x.c, c.x.win, aSel)
	xproto.ConvertSelection(c.x.c, c.x.win, aClipboard, target, aSel, xproto.TimeCurrentTime)

	wait := func(match func(xgb.Event) bool) (xgb.Event, error) {
		for {
			left := time.Until(deadline)
			if left <= 0 {
				return nil, errReadTimeout
			}
			select {
			case ev := <-c.readCh:
				if match(ev) {
					return ev, nil
				}
			case <-time.After(left):
				return nil, errReadTimeout
			}
		}
	}
	ev, err := wait(func(ev xgb.Event) bool {
		n, ok := ev.(xproto.SelectionNotifyEvent)
		return ok && n.Target == target
	})
	if err != nil {
		return nil, err
	}
	if ev.(xproto.SelectionNotifyEvent).Property == xproto.AtomNone {
		return nil, errNotOffered
	}
	limit := uint32(max/4 + 1)
	p, err := xproto.GetProperty(c.x.c, true, c.x.win, aSel, xproto.GetPropertyTypeAny, 0, limit).Reply()
	if err != nil {
		return nil, err
	}
	if p.Type != aIncr {
		if p.BytesAfter > 0 || len(p.Value) > max {
			return nil, errCode(codeTooLarge, "剪贴板内容超过 %d MB", max>>20)
		}
		return p.Value, nil
	}
	// INCR：删掉 INCR 属性（上面 GetProperty 已带 delete）即开始；每来一段新值读出并删除，空段表示结束
	var out []byte
	for {
		if _, err := wait(func(ev xgb.Event) bool {
			n, ok := ev.(xproto.PropertyNotifyEvent)
			return ok && n.Atom == aSel && n.State == xproto.PropertyNewValue
		}); err != nil {
			return nil, err
		}
		p, err := xproto.GetProperty(c.x.c, true, c.x.win, aSel, xproto.GetPropertyTypeAny, 0, limit).Reply()
		if err != nil {
			return nil, err
		}
		if len(p.Value) == 0 {
			return out, nil
		}
		out = append(out, p.Value...)
		if len(out) > max {
			return nil, errCode(codeTooLarge, "剪贴板内容超过 %d MB", max>>20)
		}
		deadline = time.Now().Add(timeout) // 有进展就续期
	}
}

// handoff：agent 退出前（面板断开 / 更新）若剪贴板还归我们，把内容交给一个常驻的 xclip 持有，
// 否则主人一走剪贴板就空了（xclip 时代内容会一直留着）。只交 1MB 以内的：更大的交给 xclip 又会遇上
// Xvnc 不收完 INCR 把它卡死的老问题（#165），宁可不留。实例镜像里一直带着 xclip；没有就算了。
func (c *clip) handoff() {
	c.mu.Lock()
	owned, cur, kind, saved := c.owned, c.cur, c.kind, c.saved
	c.mu.Unlock()
	if !owned || cur == nil || len(cur.order) == 0 {
		return
	}
	if kind == kindTyped && saved != nil {
		cur = saved // 还没来得及归还：交出去的是用户原来的内容
	}
	if len(cur.order) == 0 {
		return
	}
	target := cur.order[0]
	data := cur.targets[target]
	if len(data) == 0 || len(data) > 1_000_000 {
		return
	}
	name := c.x.atomNameCached(target)
	if isTextTarget(target) {
		name = "UTF8_STRING"
	}
	cmd := exec.Command("xclip", "-selection", "clipboard", "-t", name, "-i")
	cmd.Env = append(cmd.Environ(), "DISPLAY="+c.x.display)
	cmd.Stdin = bytes.NewReader(data)
	done := make(chan error, 1)
	if err := cmd.Start(); err != nil {
		return
	}
	go func() { done <- cmd.Wait() }() // xclip 读完输入就 fork 到后台、前台进程退出
	select {
	case <-done:
	case <-time.After(2 * time.Second):
	}
}
