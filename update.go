package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/x509"
	_ "embed"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"strconv"
	"strings"
	"time"
)

var appVersion = "dev"

//go:embed update.pub
var updatePublicKey []byte

const (
	defaultReleaseAPIURL = "https://github.com/yangjh-xbmu/md-preview/releases/latest/download/manifest.json"
	updateEventName      = "update-status-changed"
	updateCheckTimeout   = 12 * time.Second

	updateStateIdle        = "idle"
	updateStateDisabled    = "disabled"
	updateStateChecking    = "checking"
	updateStateUpToDate    = "up-to-date"
	updateStateAvailable   = "available"
	updateStateDownloading = "downloading"
	updateStateReady       = "ready"
	updateStateInstalling  = "installing"
	updateStateFailed      = "failed"
)

type UpdateSettings struct {
	AutoUpdateEnabled bool `json:"autoUpdateEnabled"`
	InstallOnExit     bool `json:"installOnExit"`
}

type UpdateStatus struct {
	Notes          string `json:"notes"`
	Progress       int    `json:"progress"`
	Sequence       uint64 `json:"sequence"`
	State          string `json:"state"`
	CurrentVersion string `json:"currentVersion"`
	LatestVersion  string `json:"latestVersion"`
	Message        string `json:"message"`

	CheckedAt string `json:"checkedAt"`
}

func defaultUpdateSettings() UpdateSettings {
	return UpdateSettings{AutoUpdateEnabled: true, InstallOnExit: true}
}

func defaultUpdateSettingsPath() string {
	dir, err := os.UserConfigDir()
	if err != nil || strings.TrimSpace(dir) == "" {
		dir = os.TempDir()
	}
	return filepath.Join(dir, "md-preview", "settings.json")
}

func loadUpdateSettings(path string) UpdateSettings {
	settings := defaultUpdateSettings()
	if data, err := os.ReadFile(path); err == nil && json.Unmarshal(data, &settings) != nil {
		return defaultUpdateSettings()
	}
	return settings
}

func saveUpdateSettings(path string, settings UpdateSettings) error {
	return writeUpdateJSON(path, settings)
}

func newUpdateStatus(version string) UpdateStatus {
	return UpdateStatus{
		State:          updateStateIdle,
		CurrentVersion: normalizeVersion(version),
		Message:        "等待检查更新",
	}
}

func normalizeVersion(version string) string {
	version = strings.TrimSpace(version)
	version = strings.TrimPrefix(version, "v")
	if version == "" {
		return "dev"
	}
	return version
}

func compareStableVersions(current, latest string) (int, error) {
	currentParts, err := parseStableVersion(current)
	if err != nil {
		return 0, err
	}
	latestParts, err := parseStableVersion(latest)
	if err != nil {
		return 0, err
	}

	for i := range currentParts {
		if currentParts[i] < latestParts[i] {
			return -1, nil
		}
		if currentParts[i] > latestParts[i] {
			return 1, nil
		}
	}
	return 0, nil
}

func parseStableVersion(version string) ([3]int, error) {
	var parts [3]int
	version = normalizeVersion(version)
	chunks := strings.Split(version, ".")
	if len(chunks) != 3 {
		return parts, fmt.Errorf("unsupported version %q", version)
	}
	for i, chunk := range chunks {
		if chunk == "" || strings.ContainsAny(chunk, "-+") {
			return parts, fmt.Errorf("unsupported version %q", version)
		}
		value, err := strconv.Atoi(chunk)
		if err != nil || value < 0 {
			return parts, fmt.Errorf("unsupported version %q", version)
		}
		parts[i] = value
	}
	return parts, nil
}

func automaticUpdateBuild(version string) bool {
	parts, err := parseStableVersion(version)
	return err == nil && parts != [3]int{}
}

func (a *App) initUpdateDefaults() {
	a.version = normalizeVersion(appVersion)
	a.releaseAPIURL = defaultReleaseAPIURL
	a.updateSettingsPath = defaultUpdateSettingsPath()
	if block, _ := pem.Decode(updatePublicKey); block != nil {
		key, _ := x509.ParsePKIXPublicKey(block.Bytes)
		a.updateKey, _ = key.(ed25519.PublicKey)
	}
	a.updateStagingDir = filepath.Join(filepath.Dir(a.updateSettingsPath), "updates", goruntime.GOOS+"-"+goruntime.GOARCH)
	a.updateHTTPClient = newUpdateHTTPClient(systemUpdateProxy)
	a.osName = goruntime.GOOS
	a.archName = goruntime.GOARCH
	if path, err := os.Executable(); err == nil {
		a.runningBinary, _ = os.Stat(path)
	}
	a.updateStatus = newUpdateStatus(a.version)
}

func (a *App) GetUpdateSettings() UpdateSettings {
	return loadUpdateSettings(a.updateSettingsPath)
}

func (a *App) SetAutoUpdateEnabled(enabled bool) (UpdateSettings, error) {
	return a.changeUpdateSettings(func(s *UpdateSettings) { s.AutoUpdateEnabled = enabled })
}

func (a *App) SetAutomaticInstallation(enabled bool) (UpdateSettings, error) {
	return a.changeUpdateSettings(func(s *UpdateSettings) { s.InstallOnExit = enabled; s.AutoUpdateEnabled = enabled })
}

func (a *App) SetInstallOnExit(enabled bool) (UpdateSettings, error) {
	return a.changeUpdateSettings(func(s *UpdateSettings) { s.InstallOnExit = enabled })
}

func (a *App) changeUpdateSettings(change func(*UpdateSettings)) (UpdateSettings, error) {
	lock, err := a.updateLock("settings.lock", false)
	if err != nil {
		return a.GetUpdateSettings(), err
	}
	defer lock.Close()
	s := a.GetUpdateSettings()
	change(&s)
	return s, saveUpdateSettings(a.updateSettingsPath, s)
}

func (a *App) GetUpdateStatus() UpdateStatus {
	a.updateMu.Lock()
	defer a.updateMu.Unlock()
	return a.updateStatus
}

func (a *App) setUpdateStatus(status UpdateStatus) UpdateStatus {
	if status.CurrentVersion == "" {
		status.CurrentVersion = a.version
	}
	a.updateMu.Lock()
	status.Sequence = a.updateStatus.Sequence + 1
	a.updateStatus = status
	a.updateMu.Unlock()
	if a.desktop != nil {
		a.desktop.Event.Emit(updateEventName, status)
	}
	return status
}

func (a *App) failUpdate(message string) UpdateStatus {
	return a.setUpdateStatus(UpdateStatus{
		State:          updateStateFailed,
		CurrentVersion: a.version,
		Message:        message,
		CheckedAt:      time.Now().Format(time.RFC3339),
	})
}

func (a *App) GetUpdateResume() string { return a.resume }

func (a *App) InstallStagedUpdate(resume string) UpdateStatus {
	if !a.updateOperation.TryLock() {
		return a.GetUpdateStatus()
	}
	defer a.updateOperation.Unlock()
	status := a.GetUpdateStatus()
	if status.State != updateStateReady {
		return status
	}
	lock, err := a.updateLock("download.lock", false)
	if err != nil {
		return a.failUpdate("另一个窗口正在更新，请稍后重试。")
	}
	defer lock.Close()
	c := a.readCache()
	if c.Release == nil || c.Release.Version != status.LatestVersion {
		return a.failUpdate("更新版本已改变，请重新检查。")
	}
	status.State = updateStateInstalling
	status.Message = "正在安装更新…"
	a.setUpdateStatus(status)
	if err := a.installPackage(status.LatestVersion, a.cachedBytes(c.Release), true, resume); err != nil {
		c.Later = time.Now().Add(updateInterval)
		_ = writeUpdateJSON(a.cachePath(), c)
		return a.failUpdate("安装失败，" + err.Error())
	}
	if a.desktop != nil {
		go a.desktop.Quit()
	}
	return status
}

func (a *App) onUpdateExit() {
	if a.updateSession == nil {
		return
	}
	a.updateSession.Close()
	if a.GetUpdateStatus().State == updateStateInstalling {
		return
	}
	last, err := a.updateLease(false)
	if err != nil {
		return
	}
	defer last.Close()
	lock, err := a.updateLock("download.lock", false)
	if err != nil {
		return
	}
	defer lock.Close()
	if r := a.exitUpdate(); r != nil {
		if err := a.installPackage(r.Version, a.cachedBytes(r), false, ""); err != nil {
			c := a.readCache()
			c.Later = time.Now().Add(updateInterval)
			_ = writeUpdateJSON(a.cachePath(), c)
			fmt.Fprintln(os.Stderr, "退出安装失败", err)
		}
	}
}

func (a *App) installPackage(version string, data []byte, restart bool, resume string) error {
	if len(data) == 0 {
		return errors.New("更新包校验失败，请重新检查更新")
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	args := []string{fmt.Sprintf("--watch=%t", a.cfg.Watch), fmt.Sprintf("--review=%t", a.cfg.Review)}
	if path := a.currentFilePath(); path != "" {
		args = append(args, "--", path)
	}
	launch := func() error {
		if !restart {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			return exec.CommandContext(ctx, exe, "--help").Run()
		}
		if a.osName == "darwin" {
			return launchMacUpdate(exe, args, resume)
		}
		cmd := exec.Command(exe, args...)
		cmd.Env = append(os.Environ(), "MD_PREVIEW_RESUME="+resume)
		return cmd.Start()
	}
	if a.osName == "darwin" {
		return a.installMacUpdate(version, data, launch)
	}
	if a.osName == "windows" {
		return replaceWindowsBinary(exe, a.runningBinary, data, launch)
	}
	return errors.New("此平台请手动安装更新")
}

func replaceWindowsBinary(exe string, running os.FileInfo, data []byte, launch func() error) error {
	current, err := os.Stat(exe)
	if err != nil || running == nil || !os.SameFile(current, running) {
		return errors.New("应用已被其他窗口更新")
	}
	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return err
	}
	if len(reader.File) != 1 || reader.File[0].Name != "md-preview.exe" || reader.File[0].UncompressedSize64 > 256<<20 {
		return errors.New("Windows 安装包格式无效")
	}
	src, err := reader.File[0].Open()
	if err != nil {
		return err
	}
	defer src.Close()
	dir, err := os.MkdirTemp(filepath.Dir(exe), ".md-update-*")
	if err != nil {
		return err
	}
	defer os.Remove(dir)
	staged := filepath.Join(dir, "md-preview.exe")
	out, err := os.OpenFile(staged, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0755)
	if err != nil {
		return err
	}
	defer os.Remove(staged)
	_, err = io.Copy(out, src)
	if err = errors.Join(err, out.Close()); err != nil {
		return err
	}
	backup := filepath.Join(dir, "previous.exe")
	if err = os.Rename(exe, backup); err != nil {
		return err
	}
	if err = os.Rename(staged, exe); err == nil {
		err = launch()
	}
	if err != nil {
		if restore := os.Rename(backup, exe); restore != nil {
			return fmt.Errorf("回滚失败，旧版保存在 %s: %w", backup, restore)
		}
		return err
	}
	os.Remove(backup)
	return nil
}
