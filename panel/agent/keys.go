package main

// 按键名 → keysym。名字与 xdotool / X11 的 keysym 名一致（面板旧路径直接把它们交给 xdotool），
// 语法同面板白名单：最多 3 个修饰键前缀（ctrl / shift / alt / super，加号连接）+ 一个键名。

import (
	"fmt"
	"strings"

	"github.com/jezek/xgb/xproto"
)

const (
	ksShiftL   xproto.Keysym = 0xffe1
	ksControlL xproto.Keysym = 0xffe3
	ksAltL     xproto.Keysym = 0xffe9
	ksSuperL   xproto.Keysym = 0xffeb
)

// 按任何组合键之前都先松开的修饰键（与面板旧路径 XDO_RELEASE_MODS 同一份清单）
var modifierKeysyms = []xproto.Keysym{
	0xffe1, 0xffe2, // Shift_L / Shift_R
	0xffe3, 0xffe4, // Control_L / Control_R
	0xffe9, 0xffea, // Alt_L / Alt_R
	0xffe7, 0xffe8, // Meta_L / Meta_R
	0xffeb, 0xffec, // Super_L / Super_R
	0xfe03, // ISO_Level3_Shift
}

var modifierNames = map[string]xproto.Keysym{
	"ctrl":  ksControlL,
	"shift": ksShiftL,
	"alt":   ksAltL,
	"super": ksSuperL,
}

var namedKeysyms = map[string]xproto.Keysym{
	"BackSpace": 0xff08, "Tab": 0xff09, "Return": 0xff0d, "Escape": 0xff1b, "Delete": 0xffff,
	"Home": 0xff50, "Left": 0xff51, "Up": 0xff52, "Right": 0xff53, "Down": 0xff54,
	"Page_Up": 0xff55, "Prior": 0xff55, "Page_Down": 0xff56, "Next": 0xff56, "End": 0xff57,
	"Insert": 0xff63, "Menu": 0xff67, "KP_Enter": 0xff8d, "space": 0x20,
	"F1": 0xffbe, "F2": 0xffbf, "F3": 0xffc0, "F4": 0xffc1, "F5": 0xffc2, "F6": 0xffc3,
	"F7": 0xffc4, "F8": 0xffc5, "F9": 0xffc6, "F10": 0xffc7, "F11": 0xffc8, "F12": 0xffc9,
}

// parseKey 解析 "ctrl+shift+Tab" 这样的键名。单个字母 / 数字按 ASCII（Latin-1 keysym 与 ASCII 同值）。
func parseKey(s string) (mods []xproto.Keysym, ks xproto.Keysym, err error) {
	parts := strings.Split(s, "+")
	if len(parts) == 0 || len(parts) > 4 {
		return nil, 0, fmt.Errorf("按键名不合法：%q", s)
	}
	for _, p := range parts[:len(parts)-1] {
		m, ok := modifierNames[strings.ToLower(p)]
		if !ok {
			return nil, 0, fmt.Errorf("按键名不合法：%q", s)
		}
		mods = append(mods, m)
	}
	name := parts[len(parts)-1]
	if k, ok := namedKeysyms[name]; ok {
		return mods, k, nil
	}
	if len(name) == 1 && ((name[0] >= 'a' && name[0] <= 'z') || (name[0] >= 'A' && name[0] <= 'Z') || (name[0] >= '0' && name[0] <= '9')) {
		return mods, xproto.Keysym(name[0]), nil
	}
	return nil, 0, fmt.Errorf("不认识的按键名：%q", name)
}

// isPasteCombo：是不是 Ctrl+V（粘贴前要先把「打字借用的剪贴板」还回去）
func isPasteCombo(mods []xproto.Keysym, ks xproto.Keysym) bool {
	return len(mods) == 1 && mods[0] == ksControlL && (ks == 'v' || ks == 'V')
}
