package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestMacArchiveRejectsUnsafeEntries(t *testing.T) {
	for _, h := range []*tar.Header{
		{Name: "md-preview.app/../../outside", Typeflag: tar.TypeReg},
		{Name: "md-preview.app/link", Typeflag: tar.TypeSymlink, Linkname: "/tmp"},
		{Name: "md-preview.app/link", Typeflag: tar.TypeLink, Linkname: "outside"},
		{Name: "other.app/file", Typeflag: tar.TypeReg},
	} {
		var b bytes.Buffer
		gz := gzip.NewWriter(&b)
		tw := tar.NewWriter(gz)
		if err := tw.WriteHeader(h); err != nil {
			t.Fatal(err)
		}
		tw.Close()
		gz.Close()
		if err := unpackMacBundle(b.Bytes(), t.TempDir()); err == nil {
			t.Fatalf("accepted %s", h.Name)
		}
	}
}

func TestMacBundleReplacement(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "文档 预览.app")
	exe := filepath.Join(target, macExecutable)
	if err := os.MkdirAll(filepath.Dir(exe), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(exe, []byte("original"), 0755); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(exe)
	if err != nil {
		t.Fatal(err)
	}
	data := testMacArchive(t)
	check := func(old bool) {
		t.Helper()
		got, err := os.Stat(exe)
		if err != nil || os.SameFile(got, info) != old {
			t.Fatalf("expected old=%v: %v", old, err)
		}
	}
	if err := replaceMacBundle(target, info, data, "0.2.1", func() error { t.Fatal("wrong version launched"); return nil }); err == nil {
		t.Fatal("wrong version accepted")
	}
	check(true)
	failed := errors.New("failed launch")
	if err := replaceMacBundle(target, info, data, "0.2.0", func() error { check(false); return failed }); !errors.Is(err, failed) {
		t.Fatalf("rollback: %v", err)
	}
	check(true)
	if err := replaceMacBundle(target, info, data, "0.2.0", func() error { check(false); return nil }); err != nil {
		t.Fatal(err)
	}
	check(false)
	if err := replaceMacBundle(target, info, data, "0.2.0", func() error { t.Fatal("stale process launched"); return nil }); err == nil {
		t.Fatal("stale process replaced new version")
	}
}

func testMacArchive(t *testing.T) []byte {
	if path := os.Getenv("MD_PREVIEW_TEST_V020_ARCHIVE"); path != "" {
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	dir := t.TempDir()
	app := filepath.Join(dir, "md-preview.app")
	if err := os.MkdirAll(filepath.Join(app, "Contents/MacOS"), 0755); err != nil {
		t.Fatal(err)
	}
	plist := `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.yangjh-xbmu.md-preview</string><key>CFBundleExecutable</key><string>md-preview</string><key>CFBundleShortVersionString</key><string>0.2.0</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`
	if err := os.WriteFile(filepath.Join(app, "Contents/Info.plist"), []byte(plist), 0644); err != nil {
		t.Fatal(err)
	}
	for _, cmd := range []*exec.Cmd{exec.Command("/bin/cp", "/usr/bin/true", filepath.Join(app, macExecutable)), exec.Command("/usr/bin/codesign", "--force", "--sign", "-", app)} {
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", err, out)
		}
	}
	cmd := exec.Command("/usr/bin/tar", "czf", "-", "-C", dir, "md-preview.app")
	cmd.Env = append(os.Environ(), "COPYFILE_DISABLE=1")
	data, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestMacUpdateHandshake(t *testing.T) {
	if os.Getenv("MD_PREVIEW_UPDATE_PIPE") == "1" {
		if os.Args[len(os.Args)-1] != "中文 $file.md" {
			os.Exit(2)
		}
		signalMacUpdateReady()
		os.Exit(0)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if err := launchMacUpdate(exe, []string{"-test.run=^TestMacUpdateHandshake$", "--", "中文 $file.md"}, ""); err != nil {
		t.Fatal(err)
	}
	if err := launchMacUpdate("/usr/bin/false", nil, ""); err == nil {
		t.Fatal("failed launch signalled ready")
	}
}
