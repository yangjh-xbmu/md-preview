package main

import (
	"strconv"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestReadOnlyEditMenu(t *testing.T) {
	root := application.NewMenu()
	addEditMenu(root)
	item := root.ItemAt(0)
	if item == nil || !item.IsSubmenu() || item.Label() != "编辑" || root.ItemAt(1) != nil {
		t.Fatal("expected a single 编辑 submenu")
	}
	edit := item.GetSubmenu()
	for i, want := range []struct {
		role  application.Role
		label string
		key   string
	}{
		{application.Copy, "复制", "CmdOrCtrl+c"},
		{application.SelectAll, "全选", "CmdOrCtrl+a"},
	} {
		got := edit.ItemAt(i)
		if got == nil || got != edit.FindByRole(want.role) || got.Label() != want.label {
			t.Errorf("expected native %s at index %d", want.label, i)
			continue
		}
		if key := application.NewMenuItem("").SetAccelerator(want.key).GetAccelerator(); got.GetAccelerator() != key {
			t.Errorf("%s shortcut = %q, want %q", want.label, got.GetAccelerator(), key)
		}
	}
	if edit.ItemAt(2) != nil {
		t.Fatal("unexpected extra command in read-only menu")
	}
}

func TestMenuShortcuts(t *testing.T) {
	_, items := buildMenu("", true, func(string) {})
	for id, shortcut := range map[string]string{
		"打开": "CmdOrCtrl+o", "关闭标签": "CmdOrCtrl+w", "重新打开关闭的标签页": "CmdOrCtrl+Shift+t", "导出": "CmdOrCtrl+s", "打印": "CmdOrCtrl+p",
		"目录": "CmdOrCtrl+t", "全屏": "F11",
		"后退": "OptionOrAlt+left", "前进": "OptionOrAlt+right",
		"上一个标签": "Ctrl+Shift+tab", "下一个标签": "Ctrl+tab",
		"阅读": "Escape", "上一处": "k", "下一处": "j",
	} {
		want := application.NewMenuItem("").SetAccelerator(shortcut).GetAccelerator()
		if got := items[id].GetAccelerator(); got != want {
			t.Errorf("%s shortcut = %q, want %q", id, got, want)
		}
	}
}

func TestMenuProjection(t *testing.T) {
	_, plain := buildMenu("", false, func(string) {})
	if plain["修订"] != nil {
		t.Fatal("review exposed without --review")
	}
	_, items := buildMenu("", true, func(string) {})
	for _, id := range []string{"打开", "关闭标签", "重新打开关闭的标签页", "导出", "打印", "目录", "全屏", "后退", "前进", "上一个标签", "下一个标签", "Light", "Dark", "Sepia", "阅读", "修订", "对照", "排版", "源码", "上一处", "下一处", "查看最新变化", "标记已阅", "清除基线", "自动更新", "检查更新", "重启安装"} {
		if items[id] == nil || items[id].Enabled() {
			t.Fatalf("missing or prematurely enabled: %s", id)
		}
	}
	items.apply(map[string]commandState{"Dark": {Enabled: true, Checked: true}, "标记已阅": {Enabled: true}})
	items.apply(map[string]commandState{"Dark": {Enabled: true}, "Light": {Enabled: true, Checked: true}, "unknown": {Enabled: true}})
	if !items["Light"].Checked() || items["Dark"].Checked() || !items["标记已阅"].Enabled() {
		t.Fatal("independent state updates lost")
	}
}

func TestQuietUpdateMenu(t *testing.T) {
	root, items := buildMenu("", false, func(string) {})
	top := root.FindByLabel("更新")
	if !items["重启安装"].Hidden() || !items["更新内容"].Hidden() {
		t.Fatal("idle menu exposes actions")
	}
	items.apply(map[string]commandState{"更新入口": {Enabled: true, Label: "更新 •"}, "重启安装": {Enabled: true}, "更新内容": {Enabled: true}})
	if top.Label() != "更新 •" || items["重启安装"].Hidden() || items["更新内容"].Hidden() {
		t.Fatal("ready menu missing")
	}
}

func TestRecentClosedMenu(t *testing.T) {
	root, items := buildMenu("", false, func(string) {})
	file := root.FindByLabel("文件")
	if file == nil || !file.IsSubmenu() {
		t.Fatal("expected 文件 submenu")
	}
	recent := file.GetSubmenu().FindByLabel("最近关闭")
	if recent == nil || !recent.IsSubmenu() {
		t.Fatal("expected 文件 > 最近关闭 submenu")
	}
	sub := recent.GetSubmenu()
	for i := 1; i <= 10; i++ {
		id := "最近关闭" + strconv.Itoa(i)
		item := sub.ItemAt(i - 1)
		if item == nil || item != items[id] {
			t.Fatalf("slot %d mismatch for %s", i, id)
		}
		if !item.Hidden() || item.Enabled() {
			t.Fatalf("%s should start hidden and disabled", id)
		}
	}
	if sub.ItemAt(10) != nil {
		t.Fatal("expected exactly 10 slots in 最近关闭 submenu")
	}

	items.apply(map[string]commandState{
		"最近关闭1": {Enabled: true, Label: "dir-a/notes.md"},
		"最近关闭2": {Enabled: true, Label: "dir-b/notes.md"},
		"最近关闭3": {Hidden: true, Enabled: false},
	})
	if items["最近关闭1"].Hidden() || !items["最近关闭1"].Enabled() || items["最近关闭1"].Label() != "dir-a/notes.md" {
		t.Fatal("最近关闭1 state not applied")
	}
	if items["最近关闭2"].Hidden() || !items["最近关闭2"].Enabled() || items["最近关闭2"].Label() != "dir-b/notes.md" {
		t.Fatal("最近关闭2 state not applied")
	}
	for i := 3; i <= 10; i++ {
		id := "最近关闭" + strconv.Itoa(i)
		if !items[id].Hidden() || items[id].Enabled() {
			t.Fatalf("unused %s should stay hidden and disabled", id)
		}
	}

	items.apply(map[string]commandState{
		"最近关闭1": {Enabled: true, Label: "notes.md"},
		"最近关闭2": {Hidden: true, Enabled: false},
	})
	if items["最近关闭1"].Label() != "notes.md" || items["最近关闭1"].Hidden() || !items["最近关闭1"].Enabled() {
		t.Fatal("最近关闭1 did not revert to basename label")
	}
	if !items["最近关闭2"].Hidden() || items["最近关闭2"].Enabled() {
		t.Fatal("最近关闭2 should be hidden and disabled when unused")
	}

	items.apply(map[string]commandState{
		"最近关闭1": {Hidden: false, Enabled: false, Label: "notes.md"},
	})
	if items["最近关闭1"].Hidden() || items["最近关闭1"].Enabled() {
		t.Fatal("最近关闭1 should stay visible and disabled when locked")
	}

	items.apply(map[string]commandState{
		"最近关闭1": {Hidden: true, Enabled: false},
	})
	for i := 1; i <= 10; i++ {
		id := "最近关闭" + strconv.Itoa(i)
		if !items[id].Hidden() || items[id].Enabled() {
			t.Fatalf("%s should be hidden and disabled when empty", id)
		}
	}
}
