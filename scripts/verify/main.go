// Run from the repository root after installing the frontend dependencies.
package main

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

func main() {
	required := flag.Bool("require-desktop", false, "fail if the macOS desktop check cannot run")
	offline := flag.Bool("offline", false, "run only the offline checks")
	flag.Parse()
	if flag.NArg() != 0 || (*required && *offline) {
		flag.Usage()
		os.Exit(2)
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
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("%s (see %s): %w", name, log.Name(), err)
	}
	return nil
}

func verify(dir string, offline, required bool) error {
	// Go embeds the Vite output, which is absent in a fresh checkout.
	if err := run(dir, "frontend", "npm", "--prefix", "frontend", "run", "build"); err != nil {
		return err
	}
	if err := runIn("frontend", dir, "keyboard-build", "node", "node_modules/typescript/bin/tsc",
		"--target", "ES2020", "--module", "commonjs", "--strict", "--outDir", dir,
		"src/keyboard.ts", "tests/keyboard.test.ts"); err != nil {
		return err
	}
	if err := run(dir, "keyboard", "node", filepath.Join(dir, "tests/keyboard.test.js")); err != nil {
		return err
	}
	if err := run(dir, "tests", "go", "test", "-count=1", "-v", "./..."); err != nil {
		return err
	}
	if err := run(dir, "vet", "go", "vet", "./..."); err != nil {
		return err
	}
	fmt.Println("PASS L0: frontend, keyboard, Go tests and vet")
	if offline {
		return nil
	}
	reason, err := unavailable()
	if err != nil {
		return err
	}
	if reason != "" {
		if required {
			return fmt.Errorf("desktop required: %s", reason)
		}
		fmt.Println("SKIP L1/L2:", reason)
		return nil
	}
	if err := desktop(dir); err != nil {
		return fmt.Errorf("L1: %w", err)
	}
	fmt.Println("PASS L1: desktop theme selection and Wiki navigation")
	if err := checkEvidence(dir); err != nil {
		return fmt.Errorf("L2: %w", err)
	}
	fmt.Println("PASS L2: window, accessibility trees and screenshots")
	return nil
}

func unavailable() (string, error) {
	if runtime.GOOS != "darwin" {
		return "desktop verification requires macOS", nil
	}
	for _, tool := range []string{"wails", "cua-driver"} {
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
