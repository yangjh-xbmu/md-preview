package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestReviewStates(t *testing.T) {
	s := snapshot{PID: 1, Window: 2, Title: lectureName, Elements: []element{
		{Role: "AXButton", Label: "标记已阅", Token: "mark"},
		{Role: "AXButton", Label: "源码", Token: "source"},
		{Role: "AXStaticText", Token: "text", Label: "上次已阅"},
		{Role: "AXStaticText", Token: "text", Label: "当前版本"},
		{Role: "AXStaticText", Token: "text", Label: "修改 · 研究方法 · 原文 L7 新版 L7 · 第 2 处，共 3 处"},
		{Role: "AXStaticText", Token: "text", Label: "问卷调查"},
		{Role: "AXStaticText", Token: "text", Label: "深度访谈"},
	}}
	step := findStep(t, "split")
	if !step.ready(s) {
		t.Fatal("missing split state")
	}
	for _, i := range []int{0, 2, 3, 4, 5, 6} {
		bad := s
		bad.Elements = append([]element(nil), s.Elements...)
		bad.Elements[i].Label = "旧状态"
		if step.ready(bad) {
			t.Errorf("missing element %d accepted", i)
		}
	}
	s.Elements[4].Label = "第 2 处，共 30 处"
	if step.ready(s) {
		t.Fatal("partial count accepted")
	}
}

func findStep(t *testing.T, name string) reviewStep {
	t.Helper()
	for _, step := range reviewSteps() {
		if step.name == name {
			return step
		}
	}
	t.Fatal(name)
	return reviewStep{}
}

func writeJSON(t *testing.T, dir, name string, v any) {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, name+".json"), data, 0600); err != nil {
		t.Fatal(err)
	}
}

// Synthetic AX responses only. No driver or GUI is launched by these tests.
func fixtureReview(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	cfg := filepath.Join(dir, "cfg")
	if err := os.MkdirAll(filepath.Join(cfg, "review"), 0700); err != nil {
		t.Fatal(err)
	}
	var pid, rev int
	var prior string
	var previous snapshot
	steps := reviewSteps()
	for i, step := range steps {
		if step.action == "start" {
			pid++
		}
		if prior != step.base {
			rev++
			prior = step.base
		}
		s := snapshot{PID: pid, Window: pid + 10, Title: lectureName, Valid: true, Width: 4, Height: 3}
		s.Bounds.Width = 800
		add := func(role, label string) {
			s.Elements = append(s.Elements, element{Role: role, Label: label, Token: "ax-" + label})
		}
		add("AXButton", step.button)
		if step.name == "previous" {
			add("AXButton", "02 研究方法 · 修改 问卷调查 → 深度访谈")
		}
		switch step.name {
		case "frozen":
			add("AXStaticText", "上次已阅")
			add("AXButton", "查看最新变化")
		case "return":
			add("AXButton", "查看最新变化")
		}
		if step.button == "查看最新变化" {
			add("AXButton", "标记已阅")
		}
		if i+1 < len(steps) {
			add("AXButton", steps[i+1].action)
		}
		for _, text := range step.text {
			add("AXStaticText", text)
		}
		writeJSON(t, dir, step.name, s)
		if step.action != "start" && step.action != "save" {
			tool, params, err := step.request(previous)
			if err != nil {
				t.Fatal(err)
			}
			route := "accessibility"
			if tool != "click" {
				route = "keyboard"
			}
			writeJSON(t, dir, step.name+"-action", map[string]any{"tool": tool, "request": params, "response": map[string]any{"delivery": map[string]string{"mode": "background"}, "route": route, "effect": "unverifiable"}})
		}
		previous = s
		writeJSON(t, filepath.Join(cfg, "review"), "record", map[string]any{"revision": fmt.Sprint(rev), "source": step.base, "cleared": step.base == ""})
		file := filepath.Join(dir, lectureName)
		if err := os.WriteFile(file, []byte(step.doc), 0600); err != nil {
			t.Fatal(err)
		}
		var buf bytes.Buffer
		img := image.NewRGBA(image.Rect(0, 0, 4, 3))
		img.SetRGBA(0, 0, color.RGBA{R: uint8(i), A: 255})
		if err := png.Encode(&buf, img); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, step.name+".png"), buf.Bytes(), 0600); err != nil {
			t.Fatal(err)
		}
		if step.name == "reading" {
			for _, theme := range themes {
				menu := s
				for _, option := range themes {
					value := "0"
					if theme == option {
						value = "1"
					}
					menu.Elements = append(menu.Elements, element{Role: "AXMenuItem", Label: option, Value: value})
				}
				writeJSON(t, dir, "theme-"+theme, menu)
				if err := os.WriteFile(filepath.Join(dir, "theme-"+theme+".png"), buf.Bytes(), 0600); err != nil {
					t.Fatal(err)
				}
			}
		}
		if err := readDisk(dir, file, cfg, step.name); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestReviewEvidence(t *testing.T) {
	dir := fixtureReview(t)
	if err := checkReview(dir); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ name, path, from, to string }{
		{"wrong process", "inline.json", `"PID":1`, `"PID":99`},
		{"wrong window", "split.json", `"window_id":11`, `"window_id":44`},
		{"missing screenshot", "initial.png", "", ""},
		{"swapped screenshot", "source.png", "PNG", "BAD"},
		{"foreign title", "fresh.json", lectureName, "other.md"},
		{"wrong comparison", "split.json", "问卷调查", "过期"},
		{"stale counter", "next.json", "第 2 处", "第 1 处"},
		{"wrong layout", "narrow.json", `"Width":800`, `"Width":1280`},
		{"wrong key target", "next-action.json", `"pid":1`, `"pid":99`},
		{"wrong click target", "pending-action.json", `"window_id":11`, `"window_id":99`},
		{"click for key", "next-action.json", "keyboard", "accessibility"},
		{"foreground keyboard", "previous-action.json", "background", "foreground"},
		{"refused key", "exit-action.json", "unverifiable", "refused"},
		{"coordinate click", "pending-action.json", "accessibility", "mouse"},
		{"missing update button", "frozen.json", "查看最新变化", "旧按钮"},
		{"missing split heading", "source.json", "上次已阅", "已阅"},
		{"missing review theme", "theme-Light.json", "", ""},
		{"missing card", "previous.json", "问卷调查", "旧"},
		{"missing hint", "frozen.json", "有新版本", "已更新"},
		{"changed source", "pending-disk.json", "152", "150"},
		{"marked unseen", "pending-disk.json", "150", "152"},
		{"restart lost baseline", "restart-disk.json", "150", "152"},
		{"cancel wrote", "cancel-disk.json", `"Revision":"3"`, `"Revision":"4"`},
		{"clear failed", "cleared-disk.json", `"Cleared":true`, `"Cleared":false`},
		{"no restart", "fresh.json", `"PID":3`, `"PID":2`},
		{"wrong hash", "split-disk.json", `"Image":"`, `"Image":"0`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(dir, tc.path)
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			defer func() {
				if err := os.WriteFile(path, raw, 0600); err != nil {
					t.Fatal(err)
				}
			}()
			if tc.from == "" {
				err = os.Remove(path)
			} else {
				changed := bytes.Replace(raw, []byte(tc.from), []byte(tc.to), 1)
				if bytes.Equal(raw, changed) {
					t.Fatal("fixture did not change")
				}
				err = os.WriteFile(path, changed, 0600)
			}
			if err != nil {
				t.Fatal(err)
			}
			if checkReview(dir) == nil {
				t.Fatal("invalid evidence accepted")
			}
		})
	}
}

func TestFocusEvidence(t *testing.T) {
	dir := t.TempDir()
	for _, tc := range []struct {
		log string
		ok  bool
	}{
		{"begin prepare 50\nend stop 50", true},
		{"begin prepare 50\nactivation initial-startup 12\nactivation initial-exit 50\nend stop 50", true},
		{"begin prepare 50", false}, {"begin prepare 50\nend stop 0", false},
		{"begin prepare 50\ninvalid\nend stop 50", false},
	} {
		if err := os.WriteFile(filepath.Join(dir, "focus.log"), []byte(tc.log), 0600); err != nil {
			t.Fatal(err)
		}
		if (checkFocus(dir) == nil) != tc.ok {
			t.Fatalf("invalid result for %s", tc.log)
		}
	}
}

func TestReviewActionTarget(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX driver stub")
	}
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	t.Setenv("REQUEST", filepath.Join(dir, "request.json"))
	if err := os.WriteFile(filepath.Join(dir, "cua-driver"), []byte(`#!/bin/sh
printf '%s' "$3" >"$REQUEST"
if [ "$2" = click ]; then
 echo '{"route":"accessibility","delivery":{"mode":"background"},"effect":"unverifiable"}'
else
 echo '{"route":"keyboard","delivery":{"mode":"background"},"effect":"unverifiable"}'
fi
`), 0700); err != nil {
		t.Fatal(err)
	}

	prev := snapshot{PID: 137, Window: 49, Elements: []element{{Role: "AXButton", Label: "标记已阅", Token: "local"}}}
	for _, name := range []string{"pending", "next", "exit", "again", "narrow"} {
		step := findStep(t, name)
		if err := step.act(dir, "", prev); err != nil {
			t.Fatal(err)
		}
		var p map[string]any
		if err := readJSON(os.Getenv("REQUEST"), &p); err != nil {
			t.Fatal(err)
		}
		if p["pid"] != float64(137) || p["window_id"] != float64(49) || p["session"] != "review-137" {
			t.Fatal(p)
		}
		if name == "narrow" {
			if p["width"] != float64(800) {
				t.Fatal(p)
			}
		} else if p["delivery_mode"] != "background" || p["x"] != nil || p["y"] != nil {
			t.Fatal(p)
		}
		if name == "pending" && p["element_token"] != "local" {
			t.Fatal(p)
		}
		if strings.HasPrefix(step.action, "key:") && p["key"] != strings.TrimPrefix(step.action, "key:") {
			t.Fatal(p)
		}
	}
	if err := findStep(t, "pending").act(dir, "", snapshot{}); err == nil {
		t.Fatal("missing AX target accepted")
	}
}

func TestReviewRejectsMixedVersions(t *testing.T) {
	dir := fixtureReview(t)
	for _, tc := range []struct {
		name   string
		labels []string
	}{
		{"return", []string{"样本为 152 人。"}},
		{"frozen", []string{"样本为 1", "52 人。"}},
		{"newer", []string{"155"}},
		{"latest", []string{"152"}},
	} {
		var s snapshot
		if err := readJSON(filepath.Join(dir, tc.name+".json"), &s); err != nil {
			t.Fatal(err)
		}
		for _, label := range tc.labels {
			s.Elements = append(s.Elements, element{Role: "AXStaticText", Label: label, Token: "bad"})
		}
		if findStep(t, tc.name).ready(s) {
			t.Error("mixed versions accepted", tc)
		}
	}
}

func TestReviewRejectsSwappedActions(t *testing.T) {
	dir := fixtureReview(t)
	path := filepath.Join(dir, "next-action.json")
	for _, name := range []string{"previous", "pending"} {
		raw, err := os.ReadFile(filepath.Join(dir, name+"-action.json"))
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(path, raw, 0600); err != nil {
			t.Fatal(err)
		}
		if checkReview(dir) == nil {
			t.Errorf("accepted %s instead of J", name)
		}
	}
}

func TestReviewNumberInSentence(t *testing.T) {
	dir := fixtureReview(t)
	var s snapshot
	if err := readJSON(filepath.Join(dir, "return.json"), &s); err != nil {
		t.Fatal(err)
	}
	step := findStep(t, "return")
	for i, e := range s.Elements {
		if e.Label == "150" {
			s.Elements[i].Label = "样本为 150 人。"
			if !step.ready(s) {
				t.Fatal("whole sentence rejected")
			}
			s.Elements[i].Label = "样本为 1500 人。"
			if step.ready(s) {
				t.Fatal("partial number accepted")
			}
			return
		}
	}
	t.Fatal("fixture missing 150")
}
