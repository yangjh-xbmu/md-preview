// Run from the repository root after installing the frontend dependencies.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

func main() {
	required := flag.Bool("require-desktop", false, "run native Wails/CUA checks on an isolated desktop only")
	offline := flag.Bool("offline", false, "run build and unit checks without a browser")
	replay := flag.String("replay", "", "validate saved native evidence only, without launching an app")
	flag.Parse()
	if flag.NArg() != 0 || (*required && *offline) || (*replay != "" && (*required || *offline)) {
		flag.Usage()
		os.Exit(2)
	}
	if *replay != "" {
		if err := checkDesktop(*replay); err != nil {
			fmt.Fprintln(os.Stderr, "FAIL replay:", err)
			os.Exit(1)
		}
		fmt.Println("PASS replay: archived themes, Wiki, review and tabs evidence only, no live desktop check")
		return
	}
	dir, err := os.MkdirTemp("", "md-preview-evidence-")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println("Evidence:", dir)
	if err := verify(dir, *offline, *required); err != nil {
		fmt.Fprintln(os.Stderr, "FAIL", err)
		os.Exit(1)
	}
}

func run(dir, name, program string, args ...string) error {
	return runIn(".", dir, name, program, args...)
}

func runIn(work, dir, name, program string, args ...string) error {
	log, err := os.Create(filepath.Join(dir, name+".log"))
	if err != nil {
		return err
	}
	defer log.Close()
	cmd := exec.Command(program, args...)
	cmd.Dir = work
	cmd.Stdout, cmd.Stderr = log, log
	cmd.Env = append(os.Environ(), "GOPROXY=off", "GOTOOLCHAIN=local", "npm_config_offline=true")
	if name == "tests" {
		cmd.Env = append(cmd.Env, "MD_PREVIEW_REVIEW_FIXTURE="+dir)
	}
	if name == "review-diff" {
		// The emitted CommonJS tests live outside the frontend's module tree.
		modules, err := filepath.Abs("frontend/node_modules")
		if err != nil {
			return err
		}
		cmd.Env = append(cmd.Env, "NODE_PATH="+modules)
	}
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("%s (see %s): %w", name, log.Name(), err)
	}
	return nil
}

func verify(dir string, offline, required bool) error {
	if required && os.Getenv("MD_PREVIEW_ISOLATED_DESKTOP") != "1" {
		return fmt.Errorf("native Wails may activate its window; -require-desktop needs MD_PREVIEW_ISOLATED_DESKTOP=1 on a dedicated test desktop")
	}
	// Go embeds the Vite output, which is absent in a fresh checkout.
	if err := run(dir, "frontend", "npm", "--prefix", "frontend", "run", "build"); err != nil {
		return err
	}
	if err := runIn("frontend", dir, "keyboard-build", "node", "node_modules/typescript/bin/tsc",
		"--target", "ES2020", "--module", "commonjs", "--strict", "--outDir", dir,
		"src/keyboard.ts", "src/tabs.ts", "tests/keyboard.test.ts", "tests/tabs.test.ts", "tests/reviewDiff.test.ts"); err != nil {
		return err
	}
	if err := run(dir, "keyboard", "node", filepath.Join(dir, "tests/keyboard.test.js")); err != nil {
		return err
	}
	if err := run(dir, "tabs", "node", filepath.Join(dir, "tests/tabs.test.js")); err != nil {
		return err
	}
	if err := run(dir, "review-diff", "node", filepath.Join(dir, "tests/reviewDiff.test.js")); err != nil {
		return err
	}
	if err := run(dir, "tests", "go", "test", "-count=1", "-v", "./..."); err != nil {
		return err
	}
	if err := run(dir, "vet", "go", "vet", "./..."); err != nil {
		return err
	}
	fmt.Println("PASS L0: frontend, keyboard, review diff, Go tests and vet")
	if offline {
		fmt.Println("SKIP headless and native L1/L2: -offline")
		return nil
	}
	if !required {
		if err := headless(dir); err != nil {
			return fmt.Errorf("headless UI: %w", err)
		}
		fmt.Println("PASS headless: themes, Wiki, rendering and local Go review workflow")
		fmt.Println("SKIP native L1/L2: no desktop app or CUA started")
		return nil
	}
	reason, err := unavailable()
	if err != nil {
		return err
	}
	if reason != "" {
		return fmt.Errorf("desktop required: %s", reason)
	}
	if err := desktop(dir); err != nil {
		return fmt.Errorf("L1: %w", err)
	}
	fmt.Println("PASS L1: desktop themes, Wiki, review and native document tabs")
	if err := checkDesktop(dir); err != nil {
		return fmt.Errorf("L2: %w", err)
	}
	fmt.Println("PASS L2: window, accessibility trees, screenshots, review source and baseline, tab actions")
	return nil
}

func unavailable() (string, error) {
	if runtime.GOOS != "darwin" {
		return "desktop verification requires macOS", nil
	}
	for _, tool := range []string{"sips", "iconutil", "codesign", "cua-driver", "swiftc"} {
		if _, err := exec.LookPath(tool); err != nil {
			return err.Error(), nil
		}
	}
	var p struct {
		Accessibility bool
		Recording     bool `json:"screen_recording"`
	}
	if err := driver(&p, "permissions", "status", "--json"); err != nil {
		return "", err
	}
	if !p.Accessibility || !p.Recording {
		return "missing Accessibility or Screen Recording permission", nil
	}
	return "", nil
}

// Share the exact desktop scenarios with the headless run. The test binary
// serves only this browser via pipes and never starts the desktop runtime.
func headless(dir string) error {
	var steps []map[string]any
	for _, s := range reviewSteps() {
		steps = append(steps, map[string]any{"name": s.name, "action": s.action, "doc": s.doc, "base": s.base, "button": s.button, "text": s.text})
	}
	data, err := json.Marshal(steps)
	if err != nil {
		return err
	}
	if err = os.WriteFile(filepath.Join(dir, "steps.json"), data, 0600); err != nil {
		return err
	}
	bin := filepath.Join(dir, "review-test")
	if runtime.GOOS == "windows" {
		bin += ".exe"
	}
	if err = run(dir, "bridge-build", "go", "test", "-c", "-o", bin, "."); err != nil {
		return err
	}
	defer os.Remove(bin)
	return runIn("frontend", dir, "headless", "node", "tests/headless.mjs", dir, bin)
}
