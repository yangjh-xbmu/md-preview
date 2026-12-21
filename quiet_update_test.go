package main

import (
	"context"
	"crypto"
	"crypto/ed25519"
	"crypto/sha512"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func signedServer(t *testing.T, payload []byte) (*App, *atomic.Int32, *atomic.Int32) {
	t.Helper()
	return signedServerVersion(t, payload, "0.3.0")
}

func signedServerVersion(t *testing.T, payload []byte, version string) (*App, *atomic.Int32, *atomic.Int32) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha512.Sum512(payload)
	sig, err := priv.Sign(nil, digest[:], crypto.SHA512)
	if err != nil {
		t.Fatal(err)
	}
	enc := base64.StdEncoding.EncodeToString
	var checks, downloads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/manifest.json" {
			checks.Add(1)
			fmt.Fprintf(w, `{"schemaVersion":1,"version":"%s","notes":"更新说明","artifacts":[{"url":"md-preview-v%s-darwin-arm64.tar.gz","platform":"darwin","arch":"arm64","size":%d,"digestAlgo":"sha512","digest":"%s","signatureAlgo":"ed25519ph","signature":"%s"}]}`, version, version, len(payload), enc(digest[:]), enc(sig))
			return
		}
		downloads.Add(1)
		w.Write(payload)
	}))
	t.Cleanup(server.Close)
	a := newTestUpdateApp(t, "0.2.1")
	a.archName = "arm64"
	a.osName = "darwin"
	a.releaseAPIURL = server.URL + "/manifest.json"
	a.updateKey = pub
	return a, &checks, &downloads
}

func TestSharedDailyUpdate(t *testing.T) {
	a, checks, downloads := signedServer(t, []byte("payload"))
	b := newTestUpdateApp(t, a.version)
	b.osName, b.archName, b.releaseAPIURL, b.updateKey, b.updateStagingDir, b.updateSettingsPath = a.osName, a.archName, a.releaseAPIURL, a.updateKey, a.updateStagingDir, a.updateSettingsPath
	if !a.GetUpdateSettings().InstallOnExit {
		t.Fatal("exit install default")
	}
	for _, app := range []*App{a, b} {
		s := app.CheckForUpdates(false)
		if s.State != "ready" || s.Notes != "更新说明" {
			t.Fatalf("%+v", s)
		}
	}
	if checks.Load() != 1 || downloads.Load() != 1 {
		t.Fatal(checks.Load(), downloads.Load())
	}
	if b.CheckForUpdates(true).State != "ready" || checks.Load() != 2 || downloads.Load() != 1 {
		t.Fatal("manual check must reuse verified package")
	}
	if err := os.WriteFile(filepath.Join(a.updateStagingDir, "package"), []byte("tamper"), 0600); err != nil {
		t.Fatal(err)
	}
	if b.CheckForUpdates(true).State != "ready" || downloads.Load() != 2 {
		t.Fatal("did not replace damaged cache")
	}
	if err := a.DeferUpdate("0.3.0", false); err != nil {
		t.Fatal(err)
	}
	if b.exitUpdate() != nil {
		t.Fatal("later still installs on exit")
	}
	if b.CheckForUpdates(true).State != "ready" {
		t.Fatal("manual check should override reminder")
	}
	if err := a.DeferUpdate("0.3.0", true); err != nil {
		t.Fatal(err)
	}
	if b.CheckForUpdates(false).State == "ready" || b.exitUpdate() != nil {
		t.Fatal("skipped release reappeared")
	}
}

func TestUpdateWindowLease(t *testing.T) {
	a, _, _ := signedServer(t, []byte("package"))
	if s := a.CheckForUpdates(false); s.State != "ready" {
		t.Fatal(s)
	}
	one, err := a.updateLease(true)
	if err != nil {
		t.Fatal(err)
	}
	two, err := a.updateLease(true)
	if err != nil {
		t.Fatal(err)
	}
	one.Close()
	if l, err := a.updateLease(false); err == nil {
		l.Close()
		t.Fatal("another window remains")
	}
	two.Close()
	l, err := a.updateLease(false)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	if a.exitUpdate() == nil {
		t.Fatal("last window must install")
	}
	a.SetInstallOnExit(false)
	if a.exitUpdate() != nil {
		t.Fatal("opt out ignored")
	}
}

func TestUpdateScheduleStops(t *testing.T) {
	a, _, _ := signedServer(t, []byte("package"))
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	done := make(chan struct{})
	go func() { a.scheduleUpdates(ctx); close(done) }()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("scheduler stuck")
	}
}

func TestBadUpdateKeyAndDigest(t *testing.T) {
	a, _, _ := signedServer(t, []byte("payload"))
	trusted := a.updateKey
	a.updateKey = make([]byte, ed25519.PublicKeySize)
	if s := a.CheckForUpdates(true); s.State != "failed" || a.exitUpdate() != nil {
		t.Fatalf("untrusted release staged: %+v", s)
	}
	a.updateKey = trusted
	if s := a.CheckForUpdates(true); s.State != "ready" {
		t.Fatalf("manual retry failed %+v", s)
	}
	r := a.readCache().Release
	if a.verifyPackage(r, []byte("changed")) == nil {
		t.Fatal("accepted modified archive")
	}
	r.Verification = nil
	if a.verifyPackage(r, []byte("payload")) == nil {
		t.Fatal("accepted unsigned release")
	}
}

func TestDailyCheckAndNoDowngrade(t *testing.T) {
	a, checks, downloads := signedServer(t, []byte("payload"))
	a.version = "0.3.0"
	if s := a.CheckForUpdates(false); s.State != updateStateUpToDate {
		t.Fatal(s)
	}
	a.CheckForUpdates(false)
	if checks.Load() != 1 || downloads.Load() != 0 {
		t.Fatal("repeated check or downgrade")
	}
	c := a.readCache()
	c.Checked = time.Now().Add(-25 * time.Hour)
	if err := writeUpdateJSON(a.cachePath(), c); err != nil {
		t.Fatal(err)
	}
	a.CheckForUpdates(false)
	if checks.Load() != 2 {
		t.Fatal("expired check not renewed")
	}
}

func TestUpdateWindowsReplacement(t *testing.T) {
	target := filepath.Join(t.TempDir(), "md-preview.exe")
	if err := os.WriteFile(target, []byte("old"), 0755); err != nil {
		t.Fatal(err)
	}
	original, err := os.Stat(target)
	if err != nil {
		t.Fatal(err)
	}
	pkg := makeTestUpdateZip(t, "new")
	if err := replaceWindowsBinary(target, original, pkg, func() error { return os.ErrInvalid }); err == nil {
		t.Fatal("expected rollback")
	}
	if b, err := os.ReadFile(target); err != nil || string(b) != "old" {
		t.Fatal("rollback did not restore executable")
	}
	if err := replaceWindowsBinary(target, original, pkg, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(target); err != nil || string(b) != "new" {
		t.Fatal("replacement failed")
	}
}
