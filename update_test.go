package main

import (
	"archive/zip"
	"bytes"
	"net/http"
	"path/filepath"
	"testing"
)

func TestAutomaticUpdateBuild(t *testing.T) {
	for version, want := range map[string]bool{"dev": false, "0.0.0": false, "0.3.0-rc1": false, "0.3.0": true} {
		if automaticUpdateBuild(version) != want {
			t.Errorf("automatic updates for %q: want %v", version, want)
		}
	}
}

func TestUpdateSettingsDefaultEnabledAndPersistence(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")

	settings := loadUpdateSettings(path)
	if !settings.AutoUpdateEnabled {
		t.Fatal("expected automatic updates enabled by default")
	}

	if err := saveUpdateSettings(path, UpdateSettings{AutoUpdateEnabled: false}); err != nil {
		t.Fatalf("saveUpdateSettings returned error: %v", err)
	}

	settings = loadUpdateSettings(path)
	if settings.AutoUpdateEnabled {
		t.Fatal("expected persisted automatic update setting to be disabled")
	}
}

func TestCompareStableVersions(t *testing.T) {
	cases := []struct {
		current string
		latest  string
		want    int
	}{
		{"0.1.1", "v0.1.2", -1},
		{"v0.2.0", "v0.1.9", 1},
		{"v1.0.0", "1.0.0", 0},
	}

	for _, tc := range cases {
		got, err := compareStableVersions(tc.current, tc.latest)
		if err != nil {
			t.Fatalf("compareStableVersions(%q, %q) returned error: %v", tc.current, tc.latest, err)
		}
		if got != tc.want {
			t.Fatalf("compareStableVersions(%q, %q) = %d, want %d", tc.current, tc.latest, got, tc.want)
		}
	}
}

func TestUpdateDisabledButManualCheckStillWorks(t *testing.T) {
	a, checks, _ := signedServer(t, []byte("package"))
	if _, err := a.SetAutoUpdateEnabled(false); err != nil {
		t.Fatal(err)
	}
	if a.CheckForUpdates(false).State != "disabled" || checks.Load() != 0 {
		t.Fatal("background check not disabled")
	}
	if s := a.CheckForUpdates(true); s.State != "ready" || checks.Load() != 1 {
		t.Fatal(s)
	}
	if a.GetUpdateSettings().AutoUpdateEnabled {
		t.Fatal("manual check changed preference")
	}
}

func makeTestUpdateZip(t *testing.T, exeContent string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("md-preview.exe")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte(exeContent)); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func newTestUpdateApp(t *testing.T, version string) *App {
	t.Helper()
	app, err := NewApp(config{Watch: false})
	if err != nil {
		t.Fatal(err)
	}
	app.version = version
	app.updateSettingsPath = filepath.Join(t.TempDir(), "settings.json")
	app.updateStagingDir = filepath.Join(t.TempDir(), "stage")
	app.osName = "windows"
	app.archName = "amd64"
	app.updateHTTPClient = http.DefaultClient
	return app
}
