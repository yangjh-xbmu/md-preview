package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

const macExecutable = "Contents/MacOS/md-preview"

func (a *App) installMacUpdate(version string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	target := filepath.Dir(filepath.Dir(filepath.Dir(exe)))
	if filepath.Ext(target) != ".app" || filepath.Join(target, macExecutable) != exe {
		return errors.New("请从 md-preview.app 启动")
	}
	args := []string{fmt.Sprintf("--watch=%t", a.cfg.Watch), fmt.Sprintf("--review=%t", a.cfg.Review)}
	if path := a.currentFilePath(); path != "" {
		args = append(args, "--", path)
	}
	return replaceMacBundle(target, a.runningBinary, a.macArchive, version, func() error { return launchMacUpdate(exe, args) })
}

func replaceMacBundle(target string, running os.FileInfo, data []byte, version string, launch func() error) error {
	parent := filepath.Dir(target)
	dir, err := os.MkdirTemp(parent, ".md-preview-update-")
	if err != nil {
		return fmt.Errorf("无法写入应用目录 %s: %w", parent, err)
	}
	defer func() {
		if dir != "" {
			os.RemoveAll(dir)
		}
	}()
	staged := filepath.Join(dir, "md-preview.app")
	if err := unpackMacBundle(data, dir); err != nil {
		return err
	}
	plist := filepath.Join(staged, "Contents/Info.plist")
	for key, want := range map[string]string{"CFBundleIdentifier": "com.yangjh-xbmu.md-preview", "CFBundleShortVersionString": version, "CFBundleExecutable": "md-preview"} {
		got, err := exec.Command("/usr/bin/plutil", "-extract", key, "raw", "-o", "-", plist).Output()
		if err != nil || strings.TrimSpace(string(got)) != want {
			return fmt.Errorf("更新包信息不匹配: %s", key)
		}
	}
	if err := exec.Command("/usr/bin/codesign", "--verify", "--strict", staged).Run(); err != nil {
		return fmt.Errorf("更新包签名校验失败: %w", err)
	}
	// Several preview processes may share one installation.
	lock, err := os.Open(filepath.Join(target, macExecutable))
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		return err
	}
	current, err := os.Stat(filepath.Join(target, macExecutable))
	if err != nil || running == nil || !os.SameFile(current, running) {
		return errors.New("应用已被其他进程更新，请重新打开")
	}
	if err := unix.RenamexNp(staged, target, unix.RENAME_SWAP); err != nil {
		return err
	}
	if err := launch(); err != nil {
		if rollback := unix.RenamexNp(staged, target, unix.RENAME_SWAP); rollback != nil {
			dir = "" // Preserve the original bundle for manual recovery.
			return fmt.Errorf("回滚失败，旧版保存在 %s: %w", staged, rollback)
		}
		return fmt.Errorf("新版启动失败，已恢复旧版: %w", err)
	}
	return nil
}

func unpackMacBundle(data []byte, dir string) error {
	gz, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return err
	}
	defer gz.Close()
	tr := tar.NewReader(io.LimitReader(gz, 256<<20))
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		if !filepath.IsLocal(h.Name) || !strings.HasPrefix(filepath.Clean(h.Name)+"/", "md-preview.app/") {
			return errors.New("更新包路径无效")
		}
		path := filepath.Join(dir, h.Name)
		switch h.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(path, 0755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
				return err
			}
			mode := os.FileMode(0644)
			if filepath.Clean(h.Name) == "md-preview.app/"+macExecutable {
				mode = 0755
			}
			file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
			if err != nil {
				return err
			}
			_, copyErr := io.Copy(file, tr)
			if err := errors.Join(copyErr, file.Close()); err != nil {
				return err
			}
		default:
			return errors.New("更新包包含不支持的文件类型")
		}
	}
}

// The old process stays alive until the new window reports runtime readiness.
func launchMacUpdate(exe string, args []string) error {
	r, w, err := os.Pipe()
	if err != nil {
		return err
	}
	defer r.Close()
	cmd := exec.Command(exe, args...)
	cmd.ExtraFiles = []*os.File{w}
	cmd.Env = append(os.Environ(), "MD_PREVIEW_UPDATE_PIPE=1")
	err = cmd.Start()
	w.Close()
	if err != nil {
		return err
	}
	defer cmd.Process.Release()
	if err := r.SetReadDeadline(time.Now().Add(30 * time.Second)); err != nil {
		cmd.Process.Kill()
		cmd.Wait()
		return err
	}
	var ready [1]byte
	if _, err := io.ReadFull(r, ready[:]); err != nil || ready[0] != 1 {
		cmd.Process.Kill()
		cmd.Wait()
		return fmt.Errorf("启动确认失败: %v", err)
	}
	return nil
}

func signalMacUpdateReady() {
	if os.Getenv("MD_PREVIEW_UPDATE_PIPE") != "1" {
		return
	}
	os.Unsetenv("MD_PREVIEW_UPDATE_PIPE")
	pipe := os.NewFile(3, "update-ready")
	if pipe != nil {
		if info, err := pipe.Stat(); err == nil && info.Mode()&os.ModeNamedPipe != 0 {
			pipe.Write([]byte{1})
		}
		pipe.Close()
	}
}
