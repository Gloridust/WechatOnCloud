package main

// 面板 ↔ woc-agent 的线协议。
//
// 面板经 docker exec 启动 agent（stdin / stdout 都接在这条 exec 流上），两个方向用同一种帧：
//
//	[4 字节大端：JSON 头长度 H][4 字节大端：二进制载荷长度 P][H 字节 JSON 头][P 字节载荷]
//
// 请求头带 id 和 op，响应头带同一个 id。agent 按到达顺序逐条执行（一条有序通道，这是它存在的意义之一），
// 所以面板侧不需要再为同一实例的输入排队。图片这类二进制内容放在载荷里，不进 JSON。
// stderr 只写给人看的日志，面板逐行转进实例日志。

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"sync"
)

const (
	protoVersion = 1
	maxHeader    = 4 << 20  // JSON 头上限：20 万字的文字也只有 ~600 KB
	maxPayload   = 80 << 20 // 载荷上限：图片最多 64 MiB，留点余量
)

type frame struct {
	head    []byte
	payload []byte
}

func readFrame(r io.Reader) (*frame, error) {
	var hdr [8]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return nil, err
	}
	h := binary.BigEndian.Uint32(hdr[0:4])
	p := binary.BigEndian.Uint32(hdr[4:8])
	if h == 0 || h > maxHeader || p > maxPayload {
		return nil, fmt.Errorf("帧长度不合法（头 %d 字节、载荷 %d 字节）", h, p)
	}
	buf := make([]byte, int(h)+int(p))
	if _, err := io.ReadFull(r, buf); err != nil {
		return nil, err
	}
	return &frame{head: buf[:h], payload: buf[h:]}, nil
}

func encodeFrame(head any, payload []byte) ([]byte, error) {
	hb, err := json.Marshal(head)
	if err != nil {
		return nil, err
	}
	if len(hb) > maxHeader || len(payload) > maxPayload {
		return nil, fmt.Errorf("帧过大（头 %d 字节、载荷 %d 字节）", len(hb), len(payload))
	}
	buf := make([]byte, 8, 8+len(hb)+len(payload))
	binary.BigEndian.PutUint32(buf[0:4], uint32(len(hb)))
	binary.BigEndian.PutUint32(buf[4:8], uint32(len(payload)))
	buf = append(buf, hb...)
	return append(buf, payload...), nil
}

// frameWriter 串行写帧：一帧一次 Write，多个 goroutine 写也不会交错。
type frameWriter struct {
	mu sync.Mutex
	w  io.Writer
}

func (fw *frameWriter) write(head any, payload []byte) error {
	buf, err := encodeFrame(head, payload)
	if err != nil {
		return err
	}
	fw.mu.Lock()
	defer fw.mu.Unlock()
	_, err = fw.w.Write(buf)
	return err
}

type request struct {
	ID           int64  `json:"id"`
	Op           string `json:"op"`
	Proto        int    `json:"proto,omitempty"`
	Text         string `json:"text,omitempty"`
	Key          string `json:"key,omitempty"`
	Mime         string `json:"mime,omitempty"`
	RequireFocus bool   `json:"requireFocus,omitempty"`
	Max          int    `json:"max,omitempty"`    // clipboard-image：最多取多少字节
	WaitMs       int    `json:"waitMs,omitempty"` // type / paste-*：按 Ctrl+V 后最多等应用来取多久
	// 仅 --jsonl 调试模式：载荷从文件读（shell 里手工测粘图用）
	PayloadFile string `json:"payloadFile,omitempty"`
}

type response struct {
	ID    int64  `json:"id"`
	OK    bool   `json:"ok"`
	Code  string `json:"code,omitempty"`
	Error string `json:"error,omitempty"`

	Version string   `json:"version,omitempty"`
	Proto   int      `json:"proto,omitempty"`
	Caps    []string `json:"caps,omitempty"`
	Display string   `json:"display,omitempty"`

	RTTMicros int64  `json:"rttUs,omitempty"`
	Focus     string `json:"focus,omitempty"`
	Consumed  *bool  `json:"consumed,omitempty"`
}

// 错误码：面板据此决定「告诉用户」还是「退回旧的 exec 路径」。
const (
	codeBadRequest   = "bad_request"   // 请求不合法（面板的 bug），不回退
	codeNoFocus      = "no_focus"      // 应用窗口没有焦点：文字没送出去，让用户先点输入框
	codeNoImage      = "no_image"      // 剪贴板里没有图片
	codeTooLarge     = "too_large"     // 内容超过上限
	codeUnmappedKey  = "unmapped_key"  // 键表里没有这个键：面板退回 xdotool（它会临时改键表）
	codeXUnavailable = "x_unavailable" // 连不上 X / X 出错：面板退回旧路径
	codeInternal     = "internal"
)

type opError struct {
	code string
	msg  string
}

func (e *opError) Error() string { return e.msg }

func errCode(code, format string, a ...any) error {
	return &opError{code: code, msg: fmt.Sprintf(format, a...)}
}
