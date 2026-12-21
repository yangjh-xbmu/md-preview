package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

func TestReleaseNotes(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("release workflow runs on Linux and macOS")
	}
	origin, checkout := t.TempDir(), t.TempDir()
	git := func(dir string, args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_AUTHOR_NAME=test", "GIT_AUTHOR_EMAIL=test@example.org", "GIT_COMMITTER_NAME=test", "GIT_COMMITTER_EMAIL=test@example.org")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	git(origin, "init", "-q")
	git(origin, "commit", "--allow-empty", "-qm", "Merge pull request #24 from test")
	const notes = "修复属性表\n\n• 显示色块 #58CC02"
	git(origin, "tag", "-a", "v1.0.0", "-m", notes)
	git(origin, "tag", "v1.0.1")
	git(origin, "tag", "-a", "v1.0.2", "-m", "Merge pull request #24\n\n修复色块")
	git(checkout, "clone", "-q", "--no-tags", origin, ".")
	git(checkout, "tag", "v1.0.0", "HEAD")
	git(origin, "commit", "--allow-empty", "-qm", "new commit")
	git(origin, "tag", "-a", "v1.0.3", "-m", "另一个提交")
	script, err := filepath.Abs("../release-notes.sh")
	if err != nil {
		t.Fatal(err)
	}
	for _, tag := range []string{"v1.0.0", "v1.0.1", "v1.0.2", "v1.0.3", "v1.0.4", "v1.0.0-rc1"} {
		cmd := exec.Command("bash", script, tag)
		cmd.Dir = checkout
		out, err := cmd.Output()
		if tag == "v1.0.0" {
			if err != nil || string(out) != notes+"\n" {
				t.Fatalf("lost annotated notes: %q %v", out, err)
			}
		} else if err == nil || len(out) != 0 {
			t.Errorf("accepted invalid tag %q: %q", tag, out)
		}
	}
}
