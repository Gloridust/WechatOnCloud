package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"

	"github.com/jezek/xgb/xproto"
)

func TestFrameRoundTrip(t *testing.T) {
	var buf bytes.Buffer
	fw := &frameWriter{w: &buf}
	img := bytes.Repeat([]byte{0x89, 'P', 'N', 'G'}, 1000)
	if err := fw.write(&request{ID: 7, Op: "paste-image", Mime: "image/png"}, img); err != nil {
		t.Fatal(err)
	}
	if err := fw.write(&request{ID: 8, Op: "type", Text: "你好，世界\n第二行"}, nil); err != nil {
		t.Fatal(err)
	}
	f, err := readFrame(&buf)
	if err != nil {
		t.Fatal(err)
	}
	var r request
	if err := json.Unmarshal(f.head, &r); err != nil || r.ID != 7 || r.Mime != "image/png" || !bytes.Equal(f.payload, img) {
		t.Fatalf("第一帧不对：%+v err=%v payload=%d", r, err, len(f.payload))
	}
	f, err = readFrame(&buf)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(f.head, &r); err != nil || r.Text != "你好，世界\n第二行" || len(f.payload) != 0 {
		t.Fatalf("第二帧不对：%+v", r)
	}
	if _, err := readFrame(&buf); err == nil {
		t.Fatal("读空了应当报 EOF")
	}
}

func TestFrameRejectsBadLengths(t *testing.T) {
	for _, hdr := range [][]byte{
		{0, 0, 0, 0, 0, 0, 0, 0},              // 头长 0
		{0xff, 0, 0, 0, 0, 0, 0, 0},           // 头太长
		{0, 0, 0, 2, 0x7f, 0, 0, 0, '{', '}'}, // 载荷太长
	} {
		if _, err := readFrame(bytes.NewReader(hdr)); err == nil || !strings.Contains(err.Error(), "帧长度不合法") {
			t.Fatalf("%v 应被拒：%v", hdr, err)
		}
	}
}

func TestParseKey(t *testing.T) {
	cases := []struct {
		in   string
		mods int
		ks   xproto.Keysym
	}{
		{"Return", 0, 0xff0d}, {"BackSpace", 0, 0xff08}, {"ctrl+v", 1, 'v'}, {"ctrl+shift+Tab", 2, 0xff09},
		{"alt+F4", 1, 0xffc1}, {"Page_Down", 0, 0xff56}, {"super+a", 1, 'a'}, {"space", 0, 0x20},
	}
	for _, c := range cases {
		mods, ks, err := parseKey(c.in)
		if err != nil || len(mods) != c.mods || ks != c.ks {
			t.Fatalf("%s → mods=%v ks=%#x err=%v", c.in, mods, ks, err)
		}
	}
	for _, bad := range []string{"", "ctrl+", "hyper+a", "ctrl+ctrl+ctrl+ctrl+a", "Retrun", "你", "ab"} {
		if _, _, err := parseKey(bad); err == nil {
			t.Fatalf("%q 应当不合法", bad)
		}
	}
	m, k, _ := parseKey("ctrl+v")
	if !isPasteCombo(m, k) {
		t.Fatal("ctrl+v 应识别为粘贴")
	}
	m, k, _ = parseKey("ctrl+shift+v")
	if isPasteCombo(m, k) {
		t.Fatal("ctrl+shift+v 不是普通粘贴")
	}
}

func TestKeymapLookup(t *testing.T) {
	// 两列键表：键码 10 = a/A，11 = Return，12 = Shift_L，13 = 1/!
	km := &keymap{min: 10, per: 2, syms: []xproto.Keysym{'a', 'A', 0xff0d, 0, 0xffe1, 0, '1', '!'}}
	check := func(ks xproto.Keysym, wantKc xproto.Keycode, wantShift, wantOK bool) {
		t.Helper()
		kc, sh, ok := km.lookup(ks)
		if kc != wantKc || sh != wantShift || ok != wantOK {
			t.Fatalf("lookup(%#x) = %d,%v,%v", ks, kc, sh, ok)
		}
	}
	check('a', 10, false, true)
	check('A', 10, true, true)
	check(0xff0d, 11, false, true)
	check('!', 13, true, true)
	check('z', 0, false, false)
	// 只登记了小写的键表：大写退回小写 + Shift
	km2 := &keymap{min: 8, per: 1, syms: []xproto.Keysym{'q'}}
	if kc, sh, ok := km2.lookup('Q'); kc != 8 || !sh || !ok {
		t.Fatalf("Q → %d %v %v", kc, sh, ok)
	}
	if got := km.codes(0xffe1); len(got) != 1 || got[0] != 12 {
		t.Fatalf("codes(Shift_L) = %v", got)
	}
}
