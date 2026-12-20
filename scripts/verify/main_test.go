package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Isolate PATH so a routing regression cannot open a real app even on a developer Mac.
func TestNoDesktopByDefault(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires POSIX executable stubs")
	}
	for _, tc := range []struct {
		name                       string
		offline, required, browser bool
		failBrowser                bool
	}{
		{name: "default", browser: true},
		{name: "offline", offline: true},
		{name: "desktop without isolation", required: true},
		{name: "missing headless browser", browser: true, failBrowser: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			t.Chdir(dir)
			if err := os.Mkdir("frontend", 0700); err != nil {
				t.Fatal(err)
			}
			t.Setenv("PATH", dir)
			t.Setenv("MD_PREVIEW_ISOLATED_DESKTOP", "")
			t.Setenv("CALLS", filepath.Join(dir, "calls"))
			if tc.failBrowser {
				t.Setenv("FAIL_BROWSER", "1")
			} else {
				t.Setenv("FAIL_BROWSER", "0")
			}
			for _, tool := range []string{"go", "node", "npm", "wails", "cua-driver"} {
				if err := os.WriteFile(filepath.Join(dir, tool), []byte(`#!/bin/sh
echo "${0##*/} $*" >> "$CALLS"
case "$*" in *headless.mjs*) exit "$FAIL_BROWSER";; esac
`), 0700); err != nil {
					t.Fatal(err)
				}
			}
			err := verify(dir, tc.offline, tc.required)
			raw, readErr := os.ReadFile(os.Getenv("CALLS"))
			if tc.required {
				if err == nil || !strings.Contains(err.Error(), "MD_PREVIEW_ISOLATED_DESKTOP") || !os.IsNotExist(readErr) {
					t.Fatalf("desktop must be blocked before launching tools: %v\n%s", err, raw)
				}
				return
			}
			if readErr != nil {
				t.Fatal(readErr)
			}
			calls := string(raw)
			if !strings.Contains(calls, "reviewDiff.test.js") || strings.Contains(calls, "cua-driver") || strings.Contains(calls, "wails") ||
				strings.Contains(calls, "headless.mjs") != tc.browser || (err != nil) != tc.failBrowser {
				t.Fatalf("unsafe or incorrect path: %v\n%s", err, calls)
			}
		})
	}
}

func TestPreparedDesktopGuard(t *testing.T) {
	t.Setenv("MD_PREVIEW_ISOLATED_DESKTOP", "")
	t.Setenv("PATH", t.TempDir())
	dir := t.TempDir()
	if err := runPrepared(dir); err == nil || !strings.Contains(err.Error(), "MD_PREVIEW_ISOLATED_DESKTOP") {
		t.Fatal(err)
	}
	if files, err := os.ReadDir(dir); err != nil || len(files) != 0 {
		t.Fatal(files, err)
	}
}

func TestBundleContents(t *testing.T) {
	src, dst := t.TempDir(), t.TempDir()
	for _, name := range []string{"build/bin/md-preview.app/Contents/MacOS/md-preview", "monitor", "Wiki-Demo.md", "README.md", "main.go", "home/settings.json", "other.md", "build/.secret"} {
		path := filepath.Join(src, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(name), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := copyDesktop(src, dst); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"main.go", "home", "other.md", "build/.secret"} {
		if _, err := os.Stat(filepath.Join(dst, name)); !os.IsNotExist(err) {
			t.Fatalf("unexpected %s", name)
		}
	}
	for _, name := range []string{"build/bin/md-preview.app/Contents/MacOS/md-preview", "monitor", "Wiki-Demo.md", "README.md"} {
		data, err := os.ReadFile(filepath.Join(dst, name))
		if err != nil || string(data) != name {
			t.Fatalf("missing %s", name)
		}
	}
}
