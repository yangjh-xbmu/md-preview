package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Run the production exit installer from a disposable .app, never the user's bundle.
func TestMacReleaseUpgrade(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	target := os.Getenv("MD_PREVIEW_UPGRADE_TARGET")
	if target == "" {
		target, err = filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		target = filepath.Join(target, "md-preview.app")
		child := filepath.Join(target, macExecutable)
		if err := os.MkdirAll(filepath.Dir(child), 0755); err != nil {
			t.Fatal(err)
		}
		if err := exec.Command("/bin/cp", exe, child).Run(); err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command(child, "-test.run=^TestMacReleaseUpgrade$", "-test.v", "-test.timeout=90s")
		cmd.Env = append(os.Environ(), "MD_PREVIEW_UPGRADE_TARGET="+target, "HOME="+t.TempDir())
		out, err := cmd.CombinedOutput()
		t.Logf("%s", out)
		if err != nil {
			t.Fatal(err)
		}
		return
	}
	if exe != filepath.Join(target, macExecutable) {
		t.Fatal("unexpected update target")
	}
	var a *App
	version, notes := "0.2.0", "更新说明"
	if dir := os.Getenv("MD_PREVIEW_TEST_RELEASE_DIR"); dir != "" {
		manifest, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
		if err != nil {
			t.Fatal(err)
		}
		var m struct{ Version, Notes string }
		if err := json.Unmarshal(manifest, &m); err != nil {
			t.Fatal(err)
		}
		version, notes = m.Version, m.Notes
		name := "md-preview-v" + version + "-darwin-" + runtime.GOARCH + ".tar.gz"
		prefix := "https://github.com/yangjh-xbmu/md-preview/releases/download/v" + version + "/"
		if !bytes.Contains(manifest, []byte(prefix+name)) {
			t.Fatal("missing release URL for", name)
		}
		// Serve the original signed archive over loopback without touching GitHub.
		manifest = bytes.ReplaceAll(manifest, []byte(prefix), nil)
		mux := http.NewServeMux()
		mux.HandleFunc("/manifest.json", func(w http.ResponseWriter, r *http.Request) { w.Write(manifest) })
		mux.HandleFunc("/"+name, func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, filepath.Join(dir, name)) })
		server := httptest.NewServer(mux)
		defer server.Close()
		a = newTestUpdateApp(t, "0.3.3")
		a.osName, a.archName = "darwin", runtime.GOARCH
		a.releaseAPIURL = server.URL + "/manifest.json"
	} else {
		a, _, _ = signedServerVersion(t, testMacArchive(t), version)
		a.version = "0.1.9"
	}
	a.updateSession, err = a.updateLease(true)
	if err != nil {
		t.Fatal(err)
	}
	s := a.CheckForUpdates(false)
	if s.State != updateStateReady || s.LatestVersion != version || s.Notes != notes || notes == "" {
		t.Fatalf("unexpected staged release: %+v", s)
	}
	t.Logf("ready %s -> %s", a.version, version)
	a.onUpdateExit()
	info, err := os.Stat(exe)
	if err != nil {
		t.Fatal(err)
	}
	if os.SameFile(info, a.runningBinary) {
		t.Fatal("old executable still active after exit")
	}
	out, err := exec.Command("/usr/bin/plutil", "-extract", "CFBundleShortVersionString", "raw", "-o", "-", filepath.Join(target, "Contents/Info.plist")).Output()
	if err != nil || strings.TrimSpace(string(out)) != version {
		t.Fatalf("installed version %q: %v", out, err)
	}
	t.Logf("installed %s and passed --help", version)
}
