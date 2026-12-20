package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"
)

type element struct {
	Role  string
	Label string
	Value string `json:"value"`
	Token string `json:"element_token"`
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
			s.token("AXPopUpButton", "Menu") != "" && s.token("AXLink", "README") != ""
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
	return nil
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

func verifyThemes(dir string, params map[string]any, ready func(snapshot) bool) error {
	click := func(token string) error {
		if token == "" {
			return errors.New("missing theme control")
		}
		return call("click", map[string]any{"pid": params["pid"], "window_id": params["window_id"], "session": params["session"], "element_token": token, "delivery_mode": "background"}, new(json.RawMessage))
	}
	open := func(name string) (snapshot, error) {
		s, err := capture(dir, name+"-closed", params, func(s snapshot) bool {
			return ready(s) && s.token("AXStaticText", "THEME") == ""
		})
		if err != nil {
			return s, err
		}
		if err = click(s.token("AXPopUpButton", "Menu")); err != nil {
			return s, err
		}
		return capture(dir, name, params, func(s snapshot) bool {
			return ready(s) && s.token("AXStaticText", "THEME") != ""
		})
	}
	menu, err := open("theme-initial")
	if err != nil {
		return err
	}
	start := slices.Index(themes, menu.selectedTheme())
	if start < 0 {
		return errors.New("theme-initial: expected exactly one checked theme menu item")
	}
	for step := 1; step <= len(themes); step++ {
		label := themes[(start+step)%len(themes)]
		if err = click(menu.token("AXMenuItem", label)); err != nil {
			return err
		}
		menu, err = open("theme-" + label)
		if err != nil {
			return err
		}
		if got := menu.selectedTheme(); got != label {
			return fmt.Errorf("theme: got %q, want %q", got, label)
		}
	}
	return click(menu.token("AXPopUpButton", "Menu"))
}

func packageDesktop(dir string) error {
	build, err := filepath.Abs("build")
	if err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(build, ".pack-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if err = buildDesktop(tmp, dir); err != nil {
		return err
	}
	dst := filepath.Join(dir, "desktop")
	if err = copyDesktop(tmp, dst); err != nil {
		return err
	}
	if err = run(dir, "verifier", "go", "build", "-trimpath", "-o", filepath.Join(dst, "verify"), "./scripts/verify"); err != nil {
		return err
	}
	fmt.Println("Bundle:", dst)
	return nil
}

// Only the native executables and public Wiki fixtures cross the VM boundary.
func copyDesktop(src, dst string) error {
	const app = "build/bin/md-preview.app"
	if err := os.CopyFS(filepath.Join(dst, app), os.DirFS(filepath.Join(src, app))); err != nil {
		return err
	}
	for _, name := range []string{"monitor", "Wiki-Demo.md", "README.md"} {
		data, err := os.ReadFile(filepath.Join(src, name))
		if err != nil {
			return err
		}
		mode := os.FileMode(0600)
		if name == "monitor" {
			mode = 0700
		}
		if err = os.WriteFile(filepath.Join(dst, name), data, mode); err != nil {
			return err
		}
	}
	return nil
}

func desktop(dir string, prepared bool) error {
	var build string
	var err error
	if !prepared {
		build, err = filepath.Abs("build")
		if err != nil {
			return err
		}
	}
	tmp, err := os.MkdirTemp(build, ".verify-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if prepared {
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		if err = copyDesktop(filepath.Dir(exe), tmp); err != nil {
			return err
		}
	} else if err = buildDesktop(tmp, dir); err != nil {
		return err
	}
	return runDesktop(tmp, dir)
}

func buildDesktop(tmp, dir string) error {
	files, err := filepath.Glob("*.go")
	if err != nil {
		return err
	}
	for _, name := range append(files, "go.mod", "go.sum", "wails.json", "build/appicon.png", "Wiki-Demo.md", "README.md") {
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
	if err := runIn(tmp, dir, "wails", "wails", "build", "-trimpath", "-s", "-m", "-nosyncgomod", "-skipbindings", "-skipembedcreate"); err != nil {
		return err
	}
	// Swift defaults to the host OS, which can be newer than the test guest.
	arch := runtime.GOARCH
	if arch == "amd64" {
		arch = "x86_64"
	}
	return run(dir, "swift", "swiftc", "-target", arch+"-apple-macos13.0", "scripts/verify/focus.swift", "-o", filepath.Join(tmp, "monitor"))
}

func runDesktop(tmp, dir string) error {
	home := filepath.Join(tmp, "home")
	cfg := filepath.Join(home, "Library/Application Support/md-preview")
	if err := os.MkdirAll(cfg, 0700); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(cfg, "settings.json"), []byte(`{"autoUpdateEnabled":false}`), 0600); err != nil {
		return err
	}
	if err := wikiDesktop(tmp, dir, home); err != nil {
		return err
	}
	return reviewDesktop(tmp, filepath.Join(dir, "review"), home, cfg)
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
	if err := verifyThemes(dir, params, func(s snapshot) bool { return s.ready(true) }); err != nil {
		return err
	}
	before, err := capture(dir, "before", params, func(s snapshot) bool { return s.ready(true) && s.token("AXMenuItem", "Light") == "" })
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
