package main

// X 连接：原子、键表、XTEST 注入、焦点判断、取服务器时间戳。
// 事件循环只做不需要等回复的事（应答剪贴板请求、转发事件），从不在里面调 .Reply()：
// xgb 的读协程在事件队列满时会阻塞，若事件循环同时在等回复就会互相卡死。

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/jezek/xgb"
	"github.com/jezek/xgb/xproto"
	"github.com/jezek/xgb/xtest"
)

type eventHandler interface {
	onSelectionRequest(e xproto.SelectionRequestEvent)
	onSelectionClear(e xproto.SelectionClearEvent)
	onSelectionNotify(e xproto.SelectionNotifyEvent)
	onPropertyNotify(e xproto.PropertyNotifyEvent)
	onXError(err xgb.Error)
}

type xconn struct {
	c        *xgb.Conn
	display  string
	setup    *xproto.SetupInfo
	root     xproto.Window
	win      xproto.Window // 我们自己的隐藏窗口：剪贴板的 owner / requestor
	maxChunk int           // 一次 ChangeProperty 最多放多少字节，超过就走 INCR 分段
	idMask   uint32        // 资源 id 掩码：id 去掉掩码位 = 所属客户端的基址，X 服务器内部建的窗口基址为 0

	atomMu sync.Mutex
	atoms  map[string]xproto.Atom

	keyMu  sync.Mutex
	keymap *keymap

	tsMu   sync.Mutex
	tsWait chan xproto.Timestamp

	closed chan struct{}
}

// 常用原子在连接时一次性 intern，后面直接用字段，事件循环里不需要查名字。
var (
	aClipboard, aTargets, aTimestamp, aMultiple, aIncr, aUTF8, aText,
	aTextPlain, aTextPlainUTF8, aImagePNG, aURIList, aGnomeFiles,
	aSel, aTS, aWMCheck xproto.Atom
)

const (
	aString  = xproto.Atom(xproto.AtomString)
	aAtom    = xproto.Atom(xproto.AtomAtom)
	aInteger = xproto.Atom(xproto.AtomInteger)
	aWindow  = xproto.Atom(xproto.AtomWindow)
)

// resolveDisplay：参数 > $DISPLAY > /tmp/.X11-unix 下第一个 socket（与面板旧路径 X_PRELUDE 同一套推断）> :1
func resolveDisplay(flagVal string) string {
	if flagVal != "" {
		return flagVal
	}
	if d := os.Getenv("DISPLAY"); d != "" {
		return d
	}
	matches, _ := filepath.Glob("/tmp/.X11-unix/X*")
	sort.Strings(matches)
	for _, m := range matches {
		if n := strings.TrimPrefix(filepath.Base(m), "X"); n != "" {
			return ":" + n
		}
	}
	return ":1"
}

func openX(display string) (*xconn, error) {
	c, err := xgb.NewConnDisplay(display)
	if err != nil {
		return nil, fmt.Errorf("连接 X 显示 %s 失败：%w", display, err)
	}
	x := &xconn{c: c, display: display, atoms: map[string]xproto.Atom{}, closed: make(chan struct{})}
	fail := func(err error) (*xconn, error) {
		c.Close()
		return nil, err
	}
	if err := xtest.Init(c); err != nil {
		return fail(fmt.Errorf("X 服务器没有 XTEST 扩展：%w", err))
	}
	x.setup = xproto.Setup(c)
	scr := x.setup.DefaultScreen(c)
	x.root = scr.Root
	x.idMask = x.setup.ResourceIdMask
	// 不开 BIG-REQUESTS：单个请求最多 MaximumRequestLength×4 字节（通常 256 KiB），减去请求头留余量
	x.maxChunk = int(x.setup.MaximumRequestLength)*4 - 64
	if x.maxChunk > 256<<10 {
		x.maxChunk = 256 << 10
	}
	if x.maxChunk < 4096 {
		x.maxChunk = 4096
	}

	if x.win, err = xproto.NewWindowId(c); err != nil {
		return fail(err)
	}
	if err := xproto.CreateWindowChecked(c, 0, x.win, x.root, -10, -10, 1, 1, 0,
		xproto.WindowClassInputOnly, 0, xproto.CwEventMask,
		[]uint32{xproto.EventMaskPropertyChange}).Check(); err != nil {
		return fail(fmt.Errorf("创建窗口失败：%w", err))
	}
	name := "woc-agent"
	xproto.ChangeProperty(c, xproto.PropModeReplace, x.win, xproto.AtomWmName, aString, 8, uint32(len(name)), []byte(name))

	for _, p := range []struct {
		dst  *xproto.Atom
		name string
	}{
		{&aClipboard, "CLIPBOARD"}, {&aTargets, "TARGETS"}, {&aTimestamp, "TIMESTAMP"}, {&aMultiple, "MULTIPLE"},
		{&aIncr, "INCR"}, {&aUTF8, "UTF8_STRING"}, {&aText, "TEXT"}, {&aTextPlain, "text/plain"},
		{&aTextPlainUTF8, "text/plain;charset=utf-8"}, {&aImagePNG, "image/png"}, {&aURIList, "text/uri-list"},
		{&aGnomeFiles, "x-special/gnome-copied-files"}, {&aSel, "WOC_AGENT_SEL"}, {&aTS, "WOC_AGENT_TS"},
		{&aWMCheck, "_NET_SUPPORTING_WM_CHECK"},
	} {
		a, err := x.atom(p.name)
		if err != nil {
			return fail(err)
		}
		*p.dst = a
	}
	return x, nil
}

func (x *xconn) close() { x.c.Close() }

func (x *xconn) isClosed() bool {
	select {
	case <-x.closed:
		return true
	default:
		return false
	}
}

func (x *xconn) atom(name string) (xproto.Atom, error) {
	x.atomMu.Lock()
	defer x.atomMu.Unlock()
	if a, ok := x.atoms[name]; ok {
		return a, nil
	}
	r, err := xproto.InternAtom(x.c, false, uint16(len(name)), name).Reply()
	if err != nil {
		return 0, fmt.Errorf("intern %s 失败：%w", name, err)
	}
	x.atoms[name] = r.Atom
	return r.Atom, nil
}

// atomNameCached 只查本地缓存（事件循环里也能调，不发请求、不等回复），用于日志。
func (x *xconn) atomNameCached(a xproto.Atom) string {
	x.atomMu.Lock()
	defer x.atomMu.Unlock()
	for n, v := range x.atoms {
		if v == a {
			return n
		}
	}
	return fmt.Sprintf("atom#%d", a)
}

// serverOwned：窗口是不是 X 服务器自己建的（客户端基址为 0）。KasmVNC 的 Xvnc 取剪贴板用的就是这种窗口，
// 剪贴板一换主人它就来取一次、同步给浏览器——那不是应用在粘贴，等「应用取走了内容」时要把它排除。
func (x *xconn) serverOwned(w xproto.Window) bool { return uint32(w)&^x.idMask == 0 }

func (x *xconn) loop(h eventHandler) {
	defer close(x.closed)
	for {
		ev, xerr := x.c.WaitForEvent()
		if ev == nil && xerr == nil {
			return // 连接断了
		}
		if xerr != nil {
			h.onXError(xerr)
			continue
		}
		switch e := ev.(type) {
		case xproto.PropertyNotifyEvent:
			if e.Window == x.win && e.Atom == aTS {
				x.tsMu.Lock()
				if x.tsWait != nil {
					select {
					case x.tsWait <- e.Time:
					default:
					}
				}
				x.tsMu.Unlock()
				continue
			}
			h.onPropertyNotify(e)
		case xproto.SelectionRequestEvent:
			h.onSelectionRequest(e)
		case xproto.SelectionClearEvent:
			h.onSelectionClear(e)
		case xproto.SelectionNotifyEvent:
			h.onSelectionNotify(e)
		case xproto.MappingNotifyEvent:
			x.keyMu.Lock()
			x.keymap = nil
			x.keyMu.Unlock()
		}
	}
}

// now 取一个真实的服务器时间戳（ICCCM：拿剪贴板不该用 CurrentTime）：往自己窗口的属性追加 0 字节，
// 服务器回的 PropertyNotify 里带着时间。拿不到就退回 CurrentTime，功能不受影响。
func (x *xconn) now() xproto.Timestamp {
	ch := make(chan xproto.Timestamp, 1)
	x.tsMu.Lock()
	x.tsWait = ch
	x.tsMu.Unlock()
	defer func() {
		x.tsMu.Lock()
		x.tsWait = nil
		x.tsMu.Unlock()
	}()
	xproto.ChangeProperty(x.c, xproto.PropModeAppend, x.win, aTS, aString, 8, 0, nil)
	select {
	case t := <-ch:
		return t
	case <-time.After(500 * time.Millisecond):
		return xproto.TimeCurrentTime
	}
}

// sync：一次往返，确认之前发出的请求（按键等）服务器都已处理。
func (x *xconn) sync() error {
	_, err := xproto.GetInputFocus(x.c).Reply()
	return err
}

func (x *xconn) rtt() (time.Duration, error) {
	t0 := time.Now()
	err := x.sync()
	return time.Since(t0), err
}

// ---------- 焦点 ----------

// focusTarget：当前键盘焦点落在哪。没有焦点（None / PointerRoot / 根窗口），或焦点在 openbox 自己的
// 支撑窗口上（它「什么都不聚焦」时就把焦点放那儿），粘贴就无处可去——转发输入条据此拒绝发送、保留文字（#201）。
func (x *xconn) focusTarget() (xproto.Window, bool, error) {
	r, err := xproto.GetInputFocus(x.c).Reply()
	if err != nil {
		return 0, false, err
	}
	f := r.Focus
	if f == xproto.WindowNone || f == xproto.Window(xproto.InputFocusPointerRoot) || f == x.root {
		return f, false, nil
	}
	if p, err := xproto.GetProperty(x.c, false, x.root, aWMCheck, aWindow, 0, 1).Reply(); err == nil && p.ValueLen == 1 && len(p.Value) >= 4 {
		if wm := xproto.Window(xgb.Get32(p.Value)); wm != 0 && wm == f {
			return f, false, nil
		}
	}
	return f, true, nil
}

// windowClass：焦点窗口（或它的祖先）的 WM_CLASS，只用于日志 / 诊断。
func (x *xconn) windowClass(w xproto.Window) string {
	for i := 0; i < 8 && w != 0 && w != x.root; i++ {
		if p, err := xproto.GetProperty(x.c, false, w, xproto.AtomWmClass, aString, 0, 64).Reply(); err == nil && p.ValueLen > 0 {
			parts := strings.Split(strings.TrimRight(string(p.Value), "\x00"), "\x00")
			return parts[len(parts)-1]
		}
		t, err := xproto.QueryTree(x.c, w).Reply()
		if err != nil {
			break
		}
		w = t.Parent
	}
	return ""
}

// ---------- 键盘 ----------

type keymap struct {
	min  xproto.Keycode
	per  int
	syms []xproto.Keysym
}

func (x *xconn) km() (*keymap, error) {
	x.keyMu.Lock()
	defer x.keyMu.Unlock()
	if x.keymap != nil {
		return x.keymap, nil
	}
	min, max := x.setup.MinKeycode, x.setup.MaxKeycode
	r, err := xproto.GetKeyboardMapping(x.c, min, byte(int(max)-int(min)+1)).Reply()
	if err != nil {
		return nil, err
	}
	x.keymap = &keymap{min: min, per: int(r.KeysymsPerKeycode), syms: r.Keysyms}
	return x.keymap, nil
}

// lookup：找能打出 ks 的键码，优先不需要 Shift 的那一列。大写字母若键表里只登记了小写，就用小写 + Shift。
func (km *keymap) lookup(ks xproto.Keysym) (kc xproto.Keycode, shift bool, ok bool) {
	if km.per == 0 {
		return 0, false, false
	}
	for col := 0; col < 2 && col < km.per; col++ {
		for i := 0; i*km.per+col < len(km.syms); i++ {
			if km.syms[i*km.per+col] == ks {
				return km.min + xproto.Keycode(i), col == 1, true
			}
		}
	}
	if ks >= 'A' && ks <= 'Z' {
		if kc, _, ok := km.lookup(ks + ('a' - 'A')); ok {
			return kc, true, true
		}
	}
	return 0, false, false
}

// codes：键表里所有能打出 ks 的键码（松开修饰键时要全松：同一个 keysym 可能登记在多个键上）。
func (km *keymap) codes(ks xproto.Keysym) []xproto.Keycode {
	var out []xproto.Keycode
	for i := 0; i*km.per < len(km.syms); i++ {
		for col := 0; col < km.per; col++ {
			if km.syms[i*km.per+col] == ks {
				out = append(out, km.min+xproto.Keycode(i))
				break
			}
		}
	}
	return out
}

var errUnmapped = errors.New("unmapped")

func (x *xconn) fake(press bool, kc xproto.Keycode) {
	t := byte(xproto.KeyRelease)
	if press {
		t = xproto.KeyPress
	}
	xtest.FakeInput(x.c, t, byte(kc), 0, x.root, 0, 0, 0)
}

// combo 按一次组合键。先把 XTEST 这边可能还按着的修饰键全部松开（#151：旧版 xdotool --clearmodifiers
// 会把用户按着的 Ctrl「按回去」、留下残留，之后的按键都带上 Ctrl；松开没按着的键，X 服务器直接丢弃），
// 再按下修饰键 → 按下并松开主键 → 倒序松开修饰键。绝不把修饰键「恢复」成按下状态。
func (x *xconn) combo(mods []xproto.Keysym, ks xproto.Keysym) error {
	km, err := x.km()
	if err != nil {
		return err
	}
	kc, needShift, ok := km.lookup(ks)
	if !ok {
		return errUnmapped
	}
	for _, m := range modifierKeysyms {
		for _, c := range km.codes(m) {
			x.fake(false, c)
		}
	}
	if needShift {
		mods = append(append([]xproto.Keysym{}, mods...), ksShiftL)
	}
	var held []xproto.Keycode
	seen := map[xproto.Keycode]bool{}
	for _, m := range mods {
		mc, _, ok := km.lookup(m)
		if !ok {
			return errUnmapped
		}
		if seen[mc] {
			continue
		}
		seen[mc] = true
		x.fake(true, mc)
		held = append(held, mc)
	}
	x.fake(true, kc)
	x.fake(false, kc)
	for i := len(held) - 1; i >= 0; i-- {
		x.fake(false, held[i])
	}
	return x.sync()
}
