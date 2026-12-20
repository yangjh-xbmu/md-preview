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
	"time"
)

type element struct {
	Role  string
	Label string
	Token string `json:"element_token"`
}

type snapshot struct {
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
	for i, name := range []string{"before", "after"} {
		path := filepath.Join(dir, name)
		var s snapshot
		data, err := os.ReadFile(path + ".json")
		if err != nil {
			return err
		}
		if err = json.Unmarshal(data, &s); err != nil {
			return err
		}
		if !s.ready(i == 0) {
			return fmt.Errorf("%s: missing expected document or controls", name)
		}
		if i == 0 {
			first = s
		} else if s.PID != first.PID || s.Window != first.Window {
			return errors.New("window changed")
		}
		if err := s.checkImage(path + ".png"); err != nil {
			return err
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

func capture(dir, name string, params map[string]any) (snapshot, error) {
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
		if s.ready(name == "before") && s.PID == params["pid"] && s.Window == params["window_id"] {
			return s, nil
		}
	}
	return s, fmt.Errorf("%s: timed out waiting for document, last title %q", name, s.Title)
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
	for _, name := range append(files, "go.mod", "go.sum", "wails.json", "build/appicon.png") {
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
	if err := runIn(tmp, dir, "wails", "wails", "build", "-s", "-m", "-nosyncgomod", "-skipbindings", "-skipembedcreate"); err != nil {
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
	file, err := filepath.Abs("Wiki-Demo.md")
	if err != nil {
		return err
	}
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
	before, err := capture(dir, "before", params)
	if err != nil {
		return err
	}
	var click json.RawMessage
	if err := call("click", map[string]any{"pid": pid, "window_id": id, "session": params["session"], "element_token": before.token("AXLink", "README")}, &click); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "click.json"), click, 0600); err != nil {
		return err
	}
	_, err = capture(dir, "after", params)
	return err
}
