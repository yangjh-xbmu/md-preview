package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// This monitor is observational. A background action does not imply that
// the OS kept the user's application in front when Wails started.
func monitorFocus(tmp, dir string, run func(func(string) error) error) error {
	bin := filepath.Join(tmp, "monitor")
	if err := runIn(".", dir, "swift", "swiftc", "scripts/verify/focus.swift", "-o", bin); err != nil {
		return err
	}
	marker := filepath.Join(tmp, "phase")
	phase := func(label string) error {
		if err := os.WriteFile(marker+".next", []byte(label), 0600); err != nil {
			return err
		}
		return os.Rename(marker+".next", marker)
	}
	if err := phase("prepare"); err != nil {
		return err
	}
	path := filepath.Join(dir, "focus.log")
	log, err := os.Create(path)
	if err != nil {
		return err
	}
	defer log.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, marker)
	cmd.Stdout, cmd.Stderr = log, os.Stderr
	if err = cmd.Start(); err != nil {
		return err
	}
	defer func() {
		if cmd.ProcessState == nil {
			cancel()
			cmd.Wait()
		}
	}()
	for deadline := time.Now().Add(8 * time.Second); ; time.Sleep(100 * time.Millisecond) {
		data, _ := os.ReadFile(path)
		if strings.HasPrefix(string(data), "begin prepare ") {
			break
		}
		if time.Now().After(deadline) {
			return errors.New("focus monitor failed to start")
		}
	}
	result := run(phase)
	if err = phase("stop"); err != nil {
		return errors.Join(result, err)
	}
	timer := time.AfterFunc(4*time.Second, cancel)
	defer timer.Stop()
	return errors.Join(result, cmd.Wait())
}

func reviewDesktop(tmp, dir, home, cfg string) error {
	if err := os.Mkdir(dir, 0700); err != nil {
		return err
	}
	return monitorFocus(tmp, dir, func(phase func(string) error) error {
		file := filepath.Join(tmp, lectureName)
		if err := os.WriteFile(file, []byte(lectureA), 0600); err != nil {
			return err
		}
		steps := reviewSteps()
		for len(steps) > 0 {
			end := 1
			for end < len(steps) && steps[end].action != "start" {
				end++
			}
			if err := reviewInstance(tmp, dir, file, home, cfg, steps[:end], phase); err != nil {
				return err
			}
			steps = steps[end:]
		}
		return nil
	})
}

func reviewInstance(tmp, dir, file, home, cfg string, steps []reviewStep, phase func(string) error) (result error) {
	name := steps[0].name
	log, err := os.Create(filepath.Join(dir, name+"-app.log"))
	if err != nil {
		return err
	}
	defer log.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	app := exec.CommandContext(ctx, filepath.Join(tmp, "build/bin/md-preview.app/Contents/MacOS/md-preview"), "--review", "--watch", file)
	app.Env = append(os.Environ(), "HOME="+home)
	app.Stdout, app.Stderr = log, log
	if err = phase(name + "-startup"); err != nil {
		return err
	}
	if err = app.Start(); err != nil {
		return err
	}
	defer func() {
		result = errors.Join(result, phase(name+"-exit"))
		timer := time.AfterFunc(5*time.Second, cancel)
		defer timer.Stop()
		signalErr := app.Process.Signal(os.Interrupt)
		_ = app.Wait()
		result = errors.Join(result, signalErr, ctx.Err())
	}()
	pid := app.Process.Pid
	id, err := waitWindow(pid)
	if err != nil {
		return err
	}
	params := map[string]any{"pid": pid, "window_id": id, "session": fmt.Sprintf("review-%d", pid), "tree_format": "elements", "max_elements": 1000}
	var prev snapshot
	for _, step := range steps {
		if step.action != "start" {
			if err = phase(step.name); err != nil {
				return err
			}
			if err = step.act(dir, file, prev); err != nil {
				return fmt.Errorf("%s: %w", step.name, err)
			}
		}
		if step.name == "reading" {
			if err = verifyThemes(tmp, dir, params, step.ready); err != nil {
				return err
			}
		}
		prev, err = capture(dir, step.name, params, func(s snapshot) bool {
			return step.ready(s)
		})
		if err != nil {
			return err
		}
		if err = readDisk(dir, file, cfg, step.name); err != nil {
			return fmt.Errorf("%s: %w", step.name, err)
		}
	}
	return nil
}

func (step reviewStep) act(dir, file string, prev snapshot) error {
	if step.action == "save" {
		if err := os.WriteFile(file+".next", []byte(step.doc), 0600); err != nil {
			return err
		}
		return os.Rename(file+".next", file)
	}
	tool, p, err := step.request(prev)
	if err != nil {
		return err
	}
	return nativeAction(filepath.Join(dir, step.name), tool, p)
}

func nativeAction(path, tool string, p map[string]any) error {
	var raw json.RawMessage
	if err := call(tool, p, &raw); err != nil {
		return err
	}
	data, err := json.Marshal(map[string]any{"tool": tool, "request": p, "response": raw})
	if err != nil {
		return err
	}
	if err := os.WriteFile(path+"-action.json", data, 0600); err != nil {
		return err
	}
	return checkNativeAction(path, tool, p)
}

func (step reviewStep) request(prev snapshot) (string, map[string]any, error) {
	p := map[string]any{"pid": prev.PID, "window_id": prev.Window, "session": fmt.Sprintf("review-%d", prev.PID)}
	tool := "click"
	switch {
	case step.action == "resize":
		tool = "set_window_frame"
		p["x"], p["y"], p["width"], p["height"] = prev.Bounds.X, prev.Bounds.Y, 800, prev.Bounds.Height
	case strings.HasPrefix(step.action, "key:"):
		tool = "press_key"
		p["key"] = strings.TrimPrefix(step.action, "key:")
	case step.action == "取消" || step.action == "确认清除":
		token := prev.button(step.action)
		if token == "" {
			return "", nil, fmt.Errorf("missing AX control %s", step.action)
		}
		p["element_token"] = token
	default:
		if prev.PID <= 0 || prev.Window <= 0 {
			return "", nil, errors.New("missing review target")
		}
		tool = "invoke_menu"
		label := step.action
		if label == "清除基线" {
			label = "清除本机基线…"
		}
		p["path"] = []string{"审阅", label}
	}
	if tool != "set_window_frame" {
		p["delivery_mode"] = "background"
	}

	return tool, p, nil
}
