package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

type element struct {
	Pixels   struct{ X, Y, W, H int } `json:"screenshot_frame"`
	Role     string
	Label    string
	Depth    int
	Enabled  bool
	Selected *bool
	Value    string `json:"value"`
	Token    string `json:"element_token"`
}

type snapshot struct {
	Bounds   struct{ X, Y, Width, Height float64 } `json:"window_bounds"`
	PID      int
	Window   int    `json:"window_id"`
	Title    string `json:"window_title"`
	Valid    bool   `json:"screenshot_frame_valid"`
	Width    int    `json:"screenshot_width"`
	Height   int    `json:"screenshot_height"`
	Elements []element
}

func (s snapshot) token(role, label string) string {
	for _, e := range s.Elements {
		if e.Role == role && e.Label == label {
			return e.Token
		}
	}
	return ""
}

func (s snapshot) ready(before bool) bool {
	if s.PID <= 0 || s.Window <= 0 {
		return false
	}
	if before {
		return s.Title == "Wiki-Demo.md" && s.token("AXHeading", "Wiki 链接导航演示") != "" &&
			s.token("AXLink", "README") != ""
	}
	return s.Title == "README.md" && s.token("AXHeading", "md-preview") != ""
}

func (s snapshot) checkImage(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	img, err := png.Decode(f)
	if err != nil {
		return err
	}
	if !s.Valid || img.Bounds().Dx() != s.Width || img.Bounds().Dy() != s.Height {
		return fmt.Errorf("invalid screenshot frame: %s", path)
	}
	if name, ok := strings.CutPrefix(filepath.Base(path), "theme-"); ok && !themeVisible(img, strings.TrimSuffix(name, ".png")) {
		return fmt.Errorf("unexpected document background: %s", path)
	}
	return nil
}

// Sample the upper document area, inside the panel and away from window chrome.
func themeVisible(img image.Image, label string) bool {
	expected, ok := map[string][3]int{"Light": {255, 255, 255}, "Dark": {13, 17, 23}, "Sepia": {247, 239, 221}}[label]
	if !ok {
		return false
	}
	near := func(v uint32, c int) bool { d := int(v>>8) - c; return d >= -9 && d <= 9 }
	hits := 0
	for y := 16; y < 36; y++ {
		for x := 15; x < 55; x++ {
			r, g, b, a := img.At(x*img.Bounds().Dx()/100, y*img.Bounds().Dy()/100).RGBA()
			if a == 65535 && near(r, expected[0]) && near(g, expected[1]) && near(b, expected[2]) {
				hits++
			}
		}
	}
	return hits >= 400
}

func checkEvidence(dir string) error {
	var click struct{ Route string }
	raw, err := os.ReadFile(filepath.Join(dir, "click.json"))
	if err != nil {
		return err
	}
	if json.Unmarshal(raw, &click) != nil || click.Route != "accessibility" {
		return errors.New("missing accessibility click evidence")
	}
	var first snapshot
	names := []string{"before", "after"}
	for _, theme := range themes {
		names = append(names, "theme-"+theme)
	}
	for i, name := range names {
		path := filepath.Join(dir, name)
		var s snapshot
		data, err := os.ReadFile(path + ".json")
		if err != nil {
			return err
		}
		if err = json.Unmarshal(data, &s); err != nil {
			return err
		}
		if !s.ready(name != "after") {
			return fmt.Errorf("%s: missing expected document or controls", name)
		}
		if theme, ok := strings.CutPrefix(name, "theme-"); ok && s.selectedTheme() != theme {
			return fmt.Errorf("%s: unexpected theme selection", name)
		}
		if i == 0 {
			first = s
		} else if s.PID != first.PID || s.Window != first.Window {
			return fmt.Errorf("%s: window changed", name)
		}
		if err := s.checkImage(path + ".png"); err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
	}
	return nil
}

func driver(out any, args ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "cua-driver", args...)
	cmd.Stderr = os.Stderr
	data, err := cmd.Output()
	if err != nil {
		return fmt.Errorf("cua-driver %s: %w", args[0], err)
	}
	return json.Unmarshal(data, out)
}

func call(tool string, params map[string]any, out any, extra ...string) error {
	data, err := json.Marshal(params)
	if err != nil {
		return err
	}
	return driver(out, append([]string{"call", tool, string(data)}, extra...)...)
}

func waitWindow(pid int) (int, error) {
	for deadline := time.Now().Add(12 * time.Second); time.Now().Before(deadline); time.Sleep(250 * time.Millisecond) {
		var result struct{ Windows []snapshot }
		if err := call("list_windows", map[string]any{"pid": pid}, &result); err != nil {
			return 0, err
		}
		for _, w := range result.Windows {
			if w.PID == pid && w.Window > 0 {
				return w.Window, nil
			}
		}
	}
	return 0, errors.New("preview window did not appear")
}

func capture(dir, name string, params map[string]any, ready func(snapshot) bool) (snapshot, error) {
	path := filepath.Join(dir, name)
	var s snapshot
	for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); time.Sleep(350 * time.Millisecond) {
		var raw json.RawMessage
		if err := call("get_window_state", params, &raw, "--screenshot-out-file", path+".png"); err != nil {
			return s, err
		}
		if err := os.WriteFile(path+".json", raw, 0600); err != nil {
			return s, err
		}
		s = snapshot{}
		if err := json.Unmarshal(raw, &s); err != nil {
			return s, err
		}
		if s.PID == params["pid"] && s.Window == params["window_id"] && ready(s) {
			return s, nil
		}
	}
	return s, fmt.Errorf("%s: timed out waiting for UI, last title %q", name, s.Title)
}

var themes = []string{"Light", "Dark", "Sepia"}

func (s snapshot) selectedTheme() string {
	selected := ""
	for _, label := range themes {
		count := 0
		for _, e := range s.Elements {
			if e.Role != "AXMenuItem" || e.Label != label {
				continue
			}
			count++
			if e.Value == "1" && selected == "" {
				selected = label
			} else if e.Value != "0" {
				return ""
			}
		}
		if count != 1 {
			return ""
		}
	}
	return selected
}

func verifyThemes(tmp, dir string, params map[string]any, ready func(snapshot) bool) error {
	// Native menus belong to the process, outside the WebView AX tree.
	read := func(name, want string) (string, error) {
		var items []element
		observed := func(s snapshot) bool {
			if !ready(s) {
				return false
			}
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			data, err := exec.CommandContext(ctx, filepath.Join(tmp, "menu-reader"), fmt.Sprint(s.PID)).Output()
			if err != nil || json.Unmarshal(data, &items) != nil {
				return false
			}
			label := (snapshot{Elements: items}).selectedTheme()
			return label != "" && (want == "" || (want == label && s.checkImage(filepath.Join(dir, name+".png")) == nil))
		}
		s, err := capture(dir, name, params, observed)
		if err != nil {
			return "", err
		}
		s.Elements = append(s.Elements, items...)
		data, err := json.Marshal(s)
		if err != nil {
			return "", err
		}
		return s.selectedTheme(), os.WriteFile(filepath.Join(dir, name+".json"), data, 0600)
	}
	initial, err := read("theme-initial", "")
	if err != nil {
		return err
	}
	start := slices.Index(themes, initial)
	for step := 1; step <= len(themes); step++ {
		label := themes[(start+step)%len(themes)]
		p := map[string]any{"pid": params["pid"], "window_id": params["window_id"], "session": params["session"], "delivery_mode": "background", "path": []string{"显示", "主题", label}}
		if err = call("invoke_menu", p, new(json.RawMessage)); err != nil {
			return err
		}
		if _, err = read("theme-"+label, label); err != nil {
			return err
		}
	}
	return nil
}

func desktop(dir string) error {
	// Package in isolation so Wails cannot replace the developer's app or bindings.
	build, err := filepath.Abs("build")
	if err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(build, ".verify-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	files, err := filepath.Glob("*.go")
	if err != nil {
		return err
	}
	for _, name := range append(files, "go.mod", "go.sum", "update.pub", "build/package-mac.sh", "build/appicon.png", "Wiki-Demo.md", "README.md") {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(tmp, name)), 0700); err != nil {
			return err
		}
		data, err := os.ReadFile(name)
		if err != nil {
			return err
		}
		if err = os.WriteFile(filepath.Join(tmp, name), data, 0600); err != nil {
			return err
		}
	}
	if err := os.CopyFS(filepath.Join(tmp, "frontend/dist"), os.DirFS("frontend/dist")); err != nil {
		return err
	}
	if err := runIn(tmp, dir, "package", "bash", "build/package-mac.sh"); err != nil {
		return err
	}
	home := filepath.Join(tmp, "home")
	cfg := filepath.Join(home, "Library/Application Support/md-preview")
	if err := os.MkdirAll(cfg, 0700); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(cfg, "settings.json"), []byte(`{"autoUpdateEnabled":false}`), 0600); err != nil {
		return err
	}
	if err := run(dir, "menu-reader", "swiftc", "scripts/verify/menu.swift", "-o", filepath.Join(tmp, "menu-reader")); err != nil {
		return err
	}
	if err := wikiDesktop(tmp, dir, home); err != nil {
		return err
	}
	if err := reviewDesktop(tmp, filepath.Join(dir, "review"), home, cfg); err != nil {
		return err
	}
	return tabsDesktop(tmp, filepath.Join(dir, "tabs"), home)
}

func wikiDesktop(tmp, dir, home string) error {
	file := filepath.Join(tmp, "Wiki-Demo.md")
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	app := exec.CommandContext(ctx, filepath.Join(tmp, "build/bin/md-preview.app/Contents/MacOS/md-preview"), "--watch=false", file)
	app.Env = append(os.Environ(), "HOME="+home)
	log, err := os.Create(filepath.Join(dir, "app.log"))
	if err != nil {
		return err
	}
	defer log.Close()
	app.Stderr, app.Stdout = log, log
	if err := app.Start(); err != nil {
		return err
	}
	defer func() { app.Process.Signal(os.Interrupt); app.Wait() }()
	pid := app.Process.Pid
	id, err := waitWindow(pid)
	if err != nil {
		return err
	}
	params := map[string]any{"pid": pid, "window_id": id, "session": fmt.Sprintf("md-preview-%d", pid), "tree_format": "elements"}
	if err := verifyThemes(tmp, dir, params, func(s snapshot) bool { return s.ready(true) }); err != nil {
		return err
	}
	before, err := capture(dir, "before", params, func(s snapshot) bool { return s.ready(true) })
	if err != nil {
		return err
	}
	var click json.RawMessage
	if err := call("click", map[string]any{"pid": pid, "window_id": id, "session": params["session"], "element_token": before.token("AXLink", "README"), "delivery_mode": "background"}, &click); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "click.json"), click, 0600); err != nil {
		return err
	}
	_, err = capture(dir, "after", params, func(s snapshot) bool { return s.ready(false) })
	return err
}
