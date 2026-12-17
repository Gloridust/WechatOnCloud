// woc-agent：跑在实例容器里的小程序，替面板把键盘输入、剪贴板送进实例的 X 桌面。
//
// 面板经 docker exec 拉起它（--stdio），stdin / stdout 就是一条有序的双向通道（帧格式见 proto.go）；
// 面板断开（stdin 读到 EOF）它就退出，不留孤儿进程。它不监听端口、不碰网络，权限与旧路径的 xdotool 相同
// （以 abc 身份连 X 显示），所以不改变实例的安全边界。
//
// 静态编译、不依赖实例镜像里的任何工具：二进制跟着面板镜像走，面板在需要时拷进容器的 /tmp，
// 修输入 / 剪贴板类问题只需要更新面板（架构守则 R5 的兼容矩阵因此只剩「面板新旧」一个维度）。
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/jezek/xgb"
)

var version = "dev" // 构建时 -ldflags "-X main.version=..." 注入

var caps = []string{"type", "key", "paste-text", "paste-image", "clipboard-image", "focus", "ping", "consumed"}

type agent struct {
	display string
	verbose bool
	x       *xconn
	clip    *clip
	jobs    chan func()
}

func (a *agent) submit(f func()) { a.jobs <- f }

// shutdown 在执行协程里收尾（等前面排队的操作做完），最多等 3 秒。
func (a *agent) shutdown() {
	done := make(chan struct{})
	a.submit(func() {
		defer close(done)
		if a.clip != nil && a.x != nil && !a.x.isClosed() {
			a.clip.handoff()
		}
	})
	select {
	case <-done:
	case <-time.After(3 * time.Second):
	}
}

func (a *agent) run() {
	for f := range a.jobs {
		f()
	}
}

// ensureX 按需连 X：容器刚起来 X 还没好、或 X 服务器重启过，下一次操作时重连，而不是让整个 agent 退出。
func (a *agent) ensureX() error {
	if a.x != nil && !a.x.isClosed() {
		return nil
	}
	if a.x != nil {
		a.clip.shutdown()
		a.x.close()
		a.x, a.clip = nil, nil
	}
	x, err := openX(a.display)
	if err != nil {
		return errCode(codeXUnavailable, "%v", err)
	}
	c := newClip(a, x)
	go x.loop(c)
	a.x, a.clip = x, c
	return nil
}

var imageMime = regexp.MustCompile(`^image/(png|jpeg|gif|webp|bmp)$`)

func (a *agent) handle(req *request, payload []byte) (resp *response, out []byte) {
	defer func() {
		if r := recover(); r != nil {
			resp, out = &response{Code: codeInternal, Error: fmt.Sprint("agent 内部错误：", r)}, nil
		}
	}()
	resp, out, err := a.dispatch(req, payload)
	if err != nil {
		var oe *opError
		if errors.As(err, &oe) {
			return &response{ID: req.ID, Code: oe.code, Error: oe.msg}, nil
		}
		return &response{ID: req.ID, Code: codeInternal, Error: err.Error()}, nil
	}
	resp.ID, resp.OK = req.ID, true
	return resp, out
}

func waitFor(req *request, def time.Duration) time.Duration {
	if req.WaitMs > 0 && req.WaitMs <= 10_000 {
		return time.Duration(req.WaitMs) * time.Millisecond
	}
	return def
}

func (a *agent) dispatch(req *request, payload []byte) (*response, []byte, error) {
	switch req.Op {
	case "hello":
		return &response{Version: version, Proto: protoVersion, Caps: caps, Display: a.display}, nil, nil

	case "ping":
		if err := a.ensureX(); err != nil {
			return nil, nil, err
		}
		d, err := a.x.rtt()
		if err != nil {
			return nil, nil, errCode(codeXUnavailable, "X 没有响应：%v", err)
		}
		return &response{RTTMicros: d.Microseconds()}, nil, nil

	case "focus":
		if err := a.ensureX(); err != nil {
			return nil, nil, err
		}
		w, ok, err := a.x.focusTarget()
		if err != nil {
			return nil, nil, errCode(codeXUnavailable, "查询焦点失败：%v", err)
		}
		if !ok {
			return nil, nil, errCode(codeNoFocus, "应用窗口没有键盘焦点")
		}
		return &response{Focus: a.x.windowClass(w)}, nil, nil

	case "type", "paste-text":
		if req.Text == "" || len(req.Text) > 1<<20 {
			return nil, nil, errCode(codeBadRequest, "文字为空或过长")
		}
		if err := a.ensureX(); err != nil {
			return nil, nil, err
		}
		if req.RequireFocus {
			if _, ok, err := a.x.focusTarget(); err != nil {
				return nil, nil, errCode(codeXUnavailable, "查询焦点失败：%v", err)
			} else if !ok {
				return nil, nil, errCode(codeNoFocus, "应用窗口没有键盘焦点：先点一下应用里的输入框")
			}
		}
		c := a.clip
		c.cancelRestore()
		kind := kindPasted
		if req.Op == "type" {
			kind = kindTyped
			c.beginBurst()
		} else {
			c.mu.Lock()
			c.saved, c.burst = nil, false // 有意换成本机的文字：之前打字借用的剪贴板不再归还
			c.mu.Unlock()
		}
		if err := c.own(textContent([]byte(req.Text)), kind); err != nil {
			return nil, nil, err
		}
		consumed, err := c.pasteNow(waitFor(req, 800*time.Millisecond))
		if req.Op == "type" {
			c.scheduleRestore()
		}
		if err != nil {
			return nil, nil, err
		}
		return &response{Consumed: &consumed}, nil, nil

	case "paste-image":
		if !imageMime.MatchString(req.Mime) {
			return nil, nil, errCode(codeBadRequest, "不支持的图片类型：%s", req.Mime)
		}
		if len(payload) == 0 {
			return nil, nil, errCode(codeBadRequest, "空图片")
		}
		if err := a.ensureX(); err != nil {
			return nil, nil, err
		}
		target, err := a.x.atom(req.Mime)
		if err != nil {
			return nil, nil, errCode(codeXUnavailable, "%v", err)
		}
		c := a.clip
		c.cancelRestore()
		c.mu.Lock()
		c.saved, c.burst = nil, false
		c.mu.Unlock()
		if err := c.own(singleContent(target, payload), kindPasted); err != nil {
			return nil, nil, err
		}
		consumed, err := c.pasteNow(waitFor(req, 2*time.Second))
		if err != nil {
			return nil, nil, err
		}
		return &response{Consumed: &consumed}, nil, nil

	case "clipboard-image":
		if err := a.ensureX(); err != nil {
			return nil, nil, err
		}
		max := maxImage
		if req.Max > 0 && req.Max < max {
			max = req.Max
		}
		c := a.clip
		if c.restorePending() {
			c.cancelRestore()
			c.restoreNow() // 剪贴板里还是刚打的字：先还回去，读到的才是用户复制的图
		}
		c.mu.Lock()
		if c.owned && c.cur != nil {
			data, ok := c.cur.targets[aImagePNG]
			c.mu.Unlock()
			if !ok {
				return nil, nil, errCode(codeNoImage, "应用剪贴板里没有图片：请先在应用里右键图片「复制」")
			}
			return &response{}, data, nil
		}
		c.mu.Unlock()
		offered, err := c.targets(time.Second)
		if err != nil || !offered[aImagePNG] {
			return nil, nil, errCode(codeNoImage, "应用剪贴板里没有图片：请先在应用里右键图片「复制」")
		}
		data, err := c.read(aImagePNG, 5*time.Second, max)
		if err != nil {
			var oe *opError
			if errors.As(err, &oe) {
				return nil, nil, err
			}
			return nil, nil, errCode(codeNoImage, "读取应用剪贴板里的图片失败：%v", err)
		}
		return &response{}, data, nil

	case "key":
		mods, ks, err := parseKey(req.Key)
		if err != nil {
			return nil, nil, errCode(codeBadRequest, "%v", err)
		}
		if err := a.ensureX(); err != nil {
			return nil, nil, err
		}
		if isPasteCombo(mods, ks) && a.clip.restorePending() {
			a.clip.cancelRestore()
			a.clip.restoreNow() // 经面板按的 Ctrl+V（粘贴桥）要贴用户原来的剪贴板，不是刚打的字
		}
		if err := a.x.combo(mods, ks); err != nil {
			if errors.Is(err, errUnmapped) {
				return nil, nil, errCode(codeUnmappedKey, "键表里没有 %s", req.Key)
			}
			return nil, nil, errCode(codeXUnavailable, "按键失败：%v", err)
		}
		return &response{}, nil, nil
	}
	return nil, nil, errCode(codeBadRequest, "未知操作：%q", req.Op)
}

func main() {
	stdio := flag.Bool("stdio", false, "以帧协议在 stdin / stdout 上服务面板（面板经 docker exec 启动时用）")
	jsonl := flag.Bool("jsonl", false, "调试：每行一个 JSON 请求，每行一个 JSON 响应")
	display := flag.String("display", "", "X 显示（默认 $DISPLAY，或 /tmp/.X11-unix 下第一个）")
	verbose := flag.Bool("v", false, "详细日志（写 stderr）")
	showVersion := flag.Bool("version", false, "打印版本")
	flag.Parse()
	log.SetFlags(0)
	log.SetPrefix("woc-agent: ")
	if !*verbose {
		xgb.Logger = log.New(io.Discard, "", 0) // 「没有 .Xauthority，改用无认证连接」之类的噪音
	}
	if *showVersion {
		fmt.Println(version)
		return
	}
	a := &agent{display: resolveDisplay(*display), verbose: *verbose, jobs: make(chan func(), 256)}
	go a.run()
	switch {
	case *stdio:
		serveStdio(a, os.Stdin, os.Stdout)
	case *jsonl:
		serveJSONL(a, os.Stdin, os.Stdout)
	default:
		fmt.Fprintln(os.Stderr, "用法：woc-agent --stdio | --jsonl [--display :1] [-v]")
		os.Exit(2)
	}
}

func serveStdio(a *agent, in io.Reader, out io.Writer) {
	fw := &frameWriter{w: out}
	r := bufio.NewReaderSize(in, 64<<10)
	for {
		f, err := readFrame(r)
		if err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				a.shutdown() // 面板断开
				os.Exit(0)
			}
			log.Printf("读请求失败：%v", err)
			os.Exit(2)
		}
		var req request
		if err := json.Unmarshal(f.head, &req); err != nil {
			_ = fw.write(&response{Code: codeBadRequest, Error: "请求不是合法 JSON"}, nil)
			continue
		}
		payload := f.payload
		a.submit(func() {
			resp, data := a.handle(&req, payload)
			if err := fw.write(resp, data); err != nil {
				log.Printf("写响应失败：%v", err)
				os.Exit(2)
			}
		})
	}
}

func serveJSONL(a *agent, in io.Reader, out io.Writer) {
	sc := bufio.NewScanner(in)
	sc.Buffer(make([]byte, 64<<10), maxHeader)
	enc := json.NewEncoder(out)
	done := make(chan struct{})
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var req request
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			_ = enc.Encode(&response{Code: codeBadRequest, Error: "请求不是合法 JSON"})
			continue
		}
		var payload []byte
		if req.PayloadFile != "" {
			b, err := os.ReadFile(req.PayloadFile)
			if err != nil {
				_ = enc.Encode(&response{ID: req.ID, Code: codeBadRequest, Error: err.Error()})
				continue
			}
			payload = b
		}
		a.submit(func() {
			resp, data := a.handle(&req, payload)
			type withLen struct {
				*response
				PayloadLen int `json:"payloadLen,omitempty"`
			}
			_ = enc.Encode(withLen{resp, len(data)})
		})
	}
	a.submit(func() { close(done) })
	<-done
	a.shutdown()
}
