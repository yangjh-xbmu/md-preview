package main

import "testing"

func TestMenuProjection(t *testing.T) {
	_, plain := buildMenu("", false, func(string) {})
	if plain["修订"] != nil {
		t.Fatal("review exposed without --review")
	}
	_, items := buildMenu("", true, func(string) {})
	for _, id := range []string{"打开", "导出", "打印", "目录", "全屏", "后退", "前进", "Light", "Dark", "Sepia", "阅读", "修订", "对照", "排版", "源码", "上一处", "下一处", "查看最新变化", "标记已阅", "清除基线", "自动更新", "检查更新", "重启安装"} {
		if items[id] == nil || items[id].Enabled() {
			t.Fatalf("missing or prematurely enabled: %s", id)
		}
	}
	items.apply(map[string]commandState{"Dark": {true, true}, "标记已阅": {true, false}})
	items.apply(map[string]commandState{"Dark": {true, false}, "Light": {true, true}, "unknown": {true, false}})
	if !items["Light"].Checked() || items["Dark"].Checked() || !items["标记已阅"].Enabled() {
		t.Fatal("independent state updates lost")
	}
}
