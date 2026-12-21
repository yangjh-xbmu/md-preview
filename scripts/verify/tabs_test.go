package main

import (
	"encoding/json"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Reduced from the v0.4.1 CUA tree. Paths, process IDs and tokens are anonymized.
func TestTabsDuplicateAlias(t *testing.T) {
	var s snapshot
	if err := readJSON("testdata/tabs-duplicate.json", &s); err != nil {
		t.Fatal(err)
	}
	if tabSteps[0].ready(s) {
		t.Fatal("two aliases of one document accepted as one tab")
	}
	// Keep the same title and body, correcting only the tab strip.
	s.Elements = append(s.Elements[:2], s.Elements[4:]...)
	s.Elements[0].Label, s.Elements[1].Label = "alpha.md", "关闭 alpha.md"
	s.Elements[3].Label = "alpha.md"
	if !tabSteps[0].ready(s) {
		t.Fatal("single document should pass after deduplication")
	}
}

func TestTabsSelectionEvidence(t *testing.T) {
	step := tabStep{action: "key:b", target: "beta.md"}
	no, yes := false, true
	rows := []element{
		{Role: "AXImage", Depth: 2, Label: step.target, Selected: &no},
		{Role: "AXStaticText", Depth: 3, Value: step.target},
		{Role: "AXButton", Depth: 2, Label: "Open", Enabled: true},
	}
	if step.pickerReady(rows, 1) {
		t.Fatal("a second text node hid an explicit negative selection")
	}
	rows[0].Selected = &yes
	if !step.pickerReady(rows, 1) {
		t.Fatal("lost selected file")
	}
}

func TestTabsReplay(t *testing.T) {
	dir := t.TempDir()
	write := func(name string, v any) {
		t.Helper()
		data, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name+".json"), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	var prev snapshot
	for _, step := range tabSteps {
		s := snapshot{PID: 42, Window: 7, Valid: true, Width: 4, Height: 3, Title: step.title}
		add := func(role, label string) {
			s.Elements = append(s.Elements, element{Role: role, Label: label, Token: step.name + label})
		}
		add("AXButton", "打开文件")
		add("AXGroup", step.title)
		add("AXHeading", step.heading)
		for _, label := range step.tabs {
			add("AXRadioButton", label)
			active := label == step.title
			s.Elements[len(s.Elements)-1].Selected = &active
			add("AXButton", "关闭 "+label)
			f := &s.Elements[len(s.Elements)-1].Pixels
			f.W, f.H = 2, 2
			if label == "beta.md" {
				f.X = 2
			}
		}
		if step.sheet {
			add("AXSheet", "")
			s.Elements = append(s.Elements, element{Role: "AXImage", Label: step.target, Depth: 2}, element{Role: "AXButton", Label: "打开", Depth: 1, Enabled: strings.HasPrefix(step.action, "key:")})
		}
		if step.action != "" {
			tool, params, err := step.request(prev)
			if err != nil {
				t.Fatal(err)
			}
			route := "accessibility"
			if tool == "press_key" || params["x"] != nil {
				route = "synthetic_events"
			}
			write(step.name+"-action", map[string]any{"tool": tool, "request": params, "response": map[string]any{"effect": "unverifiable", "route": route, "delivery": map[string]string{"mode": "background"}}})
		}
		write(step.name, s)
		f, err := os.Create(filepath.Join(dir, step.name+".png"))
		if err != nil {
			t.Fatal(err)
		}
		if err = png.Encode(f, image.NewRGBA(image.Rect(0, 0, 4, 3))); err != nil {
			t.Fatal(err)
		}
		f.Close()
		prev = s
	}
	if err := checkTabs(dir); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ name, file, from, to string }{
		{"empty body", "picker-confirm.json", "测试乙", "尚未打开"},
		{"stale title", "picker-confirm.json", "beta.md", "alpha.md"},
		{"wrong window", "closed.json", "\"window_id\":7", "\"window_id\":9"},
		{"wrong close", "closed-action.json", `"x":3`, `"x":1`},
		{"offscreen close", "picker-confirm.json", `"X":2`, `"X":4`},
		{"AX bypass", "closed-action.json", "synthetic_events", "accessibility"},
		{"refused", "closed-action.json", "unverifiable", "refused"},
		{"missing sheet", "picker.json", "AXSheet", "AXGroup"},
		{"wrong key", "picker-select-action.json", `"key":"b"`, `"key":"a"`},
		{"no key route", "picker-select-action.json", "synthetic_events", ""},
		{"wrong panel", "picker-confirm.json", `"Label":"beta.md"`, `"Label":"alpha.md"`},
		{"foreground request", "picker-select-action.json", "background", "foreground"},
		{"foreground delivery", "picker-select-action.json", `"mode":"background"`, `"mode":"foreground"`},
		{"disabled open", "picker-select.json", `"Enabled":true`, `"Enabled":false`},
		{"outside sheet", "picker.json", `"Depth":2`, `"Depth":0`},
		{"wrong active tab", "picker-confirm.json", `"Selected":false`, `"Selected":true`},
		{"stale tab", "alias-confirm.json", `"Label":"beta.md"`, `"Label":"alpha.md"`},
		{"missing screenshot", "closed.png", "", ""},
		{"missing action", "picker-confirm-action.json", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(dir, tc.file)
			original, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			defer os.WriteFile(path, original, 0600)
			if tc.from == "" {
				err = os.Remove(path)
			} else {
				changed := strings.Replace(string(original), tc.from, tc.to, 1)
				if changed == string(original) {
					t.Fatal("unchanged fixture")
				}
				err = os.WriteFile(path, []byte(changed), 0600)
			}
			if err != nil {
				t.Fatal(err)
			}
			if checkTabs(dir) == nil {
				t.Fatal("invalid evidence passed")
			}
		})
	}
	prev.Elements = append(prev.Elements, element{Role: "AXRadioButton", Label: "private/var/alpha.md", Token: "duplicate"})
	write("alias-confirm", prev)
	if checkTabs(dir) == nil {
		t.Fatal("duplicate alias passed")
	}
}
