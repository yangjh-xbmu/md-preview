package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

type tabStep struct {
	name, action, title, heading string
	tabs                         []string
	sheet                        bool
	target                       string
}

// Selecting an already open file must actually change the active document.
// Otherwise a dismissed picker could look like successful deduplication.
var tabSteps = func() []tabStep {
	one := []string{"alpha.md"}
	two := []string{"alpha.md", "beta.md"}
	steps := []tabStep{{name: "start", title: "alpha.md", heading: "测试甲", tabs: one}}
	open := func(name, target, heading string, tabs []string) {
		picker := steps[len(steps)-1]
		picker.name, picker.action, picker.sheet, picker.target = name, "打开文件", true, target
		selected := picker
		selected.name, selected.action = name+"-select", "key:"+target[:1]
		steps = append(steps, picker, selected, tabStep{name: name + "-confirm", action: "key:return", title: target, heading: heading, tabs: tabs})
	}
	open("picker", "beta.md", "测试乙", two)
	steps = append(steps, tabStep{name: "closed", action: "关闭 beta.md", title: "alpha.md", heading: "测试甲", tabs: one})
	open("again", "beta.md", "测试乙", two)
	open("alias", "alpha.md", "测试甲", two)
	return steps
}()

func (step tabStep) pickerReady(elements []element, depth int) bool {
	var target, enabled, selected, selectionKnown bool
	for _, e := range elements {
		if e.Depth <= depth {
			break
		}
		switch e.Role {
		case "AXImage", "AXStaticText", "AXTextField":
			if e.Label == step.target || e.Value == step.target {
				target = true
				if e.Selected != nil {
					selectionKnown = true
					selected = selected || *e.Selected
				}
			}
		case "AXButton":
			if e.Label == "Open" || e.Label == "打开" {
				enabled = e.Enabled
			}
		}
	}
	// Some panel views expose selection on a row, not its filename.
	// This only permits Return. The next step requires a different document.
	if strings.HasPrefix(step.action, "key:") {
		return target && enabled && (!selectionKnown || selected)
	}
	return target
}

func (step tabStep) ready(s snapshot) bool {
	if s.PID <= 0 || s.Window <= 0 || s.Title != step.title {
		return false
	}
	var tabs, closes []string
	var panel bool
	for i, e := range s.Elements {
		switch e.Role {
		case "AXSheet":
			return step.sheet && step.pickerReady(s.Elements[i+1:], e.Depth)
		case "AXGroup":
			// WebKit labels the tab panel with its active tab via aria-labelledby.
			// This is required even if AXRadioButton omits both state fields.
			if slices.Contains(step.tabs, e.Label) && e.Label != step.title {
				return false
			}
			panel = panel || e.Label == step.title
		case "AXRadioButton":
			active := e.Label == step.title
			if e.Selected != nil && *e.Selected != active || (e.Value == "1" || e.Value == "0") && (e.Value == "1") != active {
				return false
			}
			tabs = append(tabs, e.Label)
		case "AXButton":
			if name, ok := strings.CutPrefix(e.Label, "关闭 "); ok && e.Token != "" {
				closes = append(closes, name)
			}
		}
	}
	return !step.sheet && panel && s.token("AXHeading", step.heading) != "" && s.button("打开文件") != "" && slices.Equal(tabs, step.tabs) && slices.Equal(closes, step.tabs)
}

func tabParams(pid, id int) map[string]any {
	return map[string]any{"pid": pid, "window_id": id, "session": fmt.Sprintf("tabs-%d", pid)}
}

func (step tabStep) request(prev snapshot) (string, map[string]any, error) {
	p := tabParams(prev.PID, prev.Window)
	p["delivery_mode"] = "background"
	if key, ok := strings.CutPrefix(step.action, "key:"); ok {
		p["key"] = key
		return "press_key", p, nil
	}
	token := prev.token("AXButton", step.action)
	if token == "" {
		return "", nil, fmt.Errorf("missing button %s", step.action)
	}
	// AXPress alone can close a tab even when another view covers the ×.
	if strings.HasPrefix(step.action, "关闭 ") {
		for _, e := range prev.Elements {
			if e.Token != token {
				continue
			}
			f := e.Pixels
			if !prev.Valid || f.X < 0 || f.Y < 0 || f.W <= 0 || f.H <= 0 || f.X > prev.Width-f.W || f.Y > prev.Height-f.H {
				return "", nil, fmt.Errorf("close button outside screenshot: %+v", f)
			}
			p["x"], p["y"] = f.X+f.W/2, f.Y+f.H/2
			return "click", p, nil
		}
	}
	p["element_token"] = token
	return "click", p, nil
}

func checkTabs(dir string) error {
	var prev snapshot
	for _, step := range tabSteps {
		path := filepath.Join(dir, step.name)
		var s snapshot
		if err := readJSON(path+".json", &s); err != nil {
			return err
		}
		if !step.ready(s) {
			return fmt.Errorf("%s: expected %s, %s, tabs %v or matching file sheet", step.name, step.title, step.heading, step.tabs)
		}
		if step.action != "" {
			if prev.PID != s.PID || prev.Window != s.Window {
				return fmt.Errorf("%s: window changed", step.name)
			}
			tool, p, err := step.request(prev)
			if err != nil {
				return err
			}
			if err = checkNativeAction(path, tool, p); err != nil {
				return fmt.Errorf("%s: %w", step.name, err)
			}
		}
		if err := s.checkImage(path + ".png"); err != nil {
			return err
		}
		prev = s
	}
	return nil
}

func tabsDesktop(tmp, dir, home string) error {
	if err := os.Mkdir(dir, 0700); err != nil {
		return err
	}
	docs := filepath.Join(tmp, "documents")
	if err := os.Mkdir(docs, 0700); err != nil {
		return err
	}
	for name, heading := range map[string]string{"alpha.md": "测试甲", "beta.md": "测试乙"} {
		if err := os.WriteFile(filepath.Join(docs, name), []byte("# "+heading+"\n"), 0600); err != nil {
			return err
		}
	}
	alias := filepath.Join(tmp, "alias")
	if err := os.Symlink(docs, alias); err != nil {
		return err
	}
	return monitorFocus(tmp, dir, func(phase func(string) error) error {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
		defer cancel()
		app := exec.CommandContext(ctx, filepath.Join(tmp, "build/bin/md-preview.app/Contents/MacOS/md-preview"), "--watch=false", filepath.Join(alias, "alpha.md"))
		app.Env = append(os.Environ(), "HOME="+home)
		if err := phase("tabs-start"); err != nil {
			return err
		}
		if err := app.Start(); err != nil {
			return err
		}
		defer func() { cancel(); app.Wait() }()
		pid := app.Process.Pid
		id, err := waitWindow(pid)
		if err != nil {
			return err
		}
		params := tabParams(pid, id)
		params["tree_format"] = "elements"
		params["max_elements"] = 1000
		var prev snapshot
		for _, step := range tabSteps {
			if err = phase(step.name); err != nil {
				return err
			}
			if step.action != "" {
				tool, p, err := step.request(prev)
				if err != nil {
					return err
				}
				if err = nativeAction(filepath.Join(dir, step.name), tool, p); err != nil {
					return fmt.Errorf("%s: %w", step.name, err)
				}
			}
			prev, err = capture(dir, step.name, params, step.ready)
			if err != nil {
				return fmt.Errorf("tabs/%s: %w", step.name, err)
			}
		}
		return phase("tabs-exit")
	})
}
