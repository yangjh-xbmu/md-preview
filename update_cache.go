package main

import (
	"bytes"
	"context"
	"crypto"
	"crypto/ed25519"
	"crypto/sha512"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/wailsapp/wails/v3/pkg/updater"
	"github.com/wailsapp/wails/v3/pkg/updater/providers/endpoint"
)

const updateInterval = 24 * time.Hour
const maxPackage = 64 << 20

type updateCache struct {
	Checked time.Time
	Release *updater.Release
	Skip    string
	Later   time.Time
}

func writeUpdateJSON(path string, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return writeUpdateFile(path, data)
}

func writeUpdateFile(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".update-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func (a *App) updateLock(name string, shared bool) (*os.File, error) {
	if err := os.MkdirAll(a.updateStagingDir, 0700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(a.updateStagingDir, name), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err := lockPreviewFile(f, shared); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func (a *App) updateLease(shared bool) (*os.File, error) { return a.updateLock("windows.lock", shared) }

func (a *App) cachePath() string { return filepath.Join(a.updateStagingDir, "state.json") }

func (a *App) packagePath() string { return filepath.Join(a.updateStagingDir, "package") }

func (a *App) readCache() updateCache {
	var c updateCache
	if b, err := os.ReadFile(a.cachePath()); err == nil {
		if json.Unmarshal(b, &c) != nil {
			return updateCache{}
		}
	}
	return c
}

func (a *App) verifyPackage(r *updater.Release, data []byte) error {
	v := r.Verification
	if len(a.updateKey) != ed25519.PublicKeySize || v == nil || v.SignatureAlgo != "ed25519ph" || v.DigestAlgo != "sha512" {
		return errors.New("更新包缺少可信签名")
	}
	if len(data) == 0 || len(data) > maxPackage || int64(len(data)) != r.Artifact.Size {
		return errors.New("更新包大小不匹配")
	}
	sum := sha512.Sum512(data)
	if !bytes.Equal(sum[:], v.Digest) || ed25519.VerifyWithOptions(a.updateKey, sum[:], v.Signature, &ed25519.Options{Hash: crypto.SHA512}) != nil {
		return errors.New("更新包签名校验失败")
	}
	return nil
}

func (a *App) cachedBytes(r *updater.Release) []byte {
	if r == nil || r.Artifact.Platform != a.osName || r.Artifact.Arch != a.archName {
		return nil
	}
	if cmp, err := compareStableVersions(a.version, r.Version); err != nil || cmp >= 0 {
		return nil
	}
	info, err := os.Stat(a.packagePath())
	if err != nil || info.Size() > maxPackage {
		return nil
	}
	b, err := os.ReadFile(a.packagePath())
	if err != nil || a.verifyPackage(r, b) != nil {
		return nil
	}
	return b
}

func (a *App) scheduleUpdates(ctx context.Context) {
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for ctx.Err() == nil {
		a.CheckForUpdates(false)
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

type packageBuffer struct{ bytes.Buffer }

func (b *packageBuffer) Write(data []byte) (int, error) {
	if b.Len()+len(data) > maxPackage {
		return 0, errors.New("更新包过大")
	}
	return b.Buffer.Write(data)
}

func (a *App) CheckForUpdates(manual bool) UpdateStatus {
	if !a.updateOperation.TryLock() {
		return a.GetUpdateStatus()
	}
	defer a.updateOperation.Unlock()
	if s := a.GetUpdateStatus(); s.State == updateStateInstalling {
		return s
	}
	lock, err := a.updateLock("download.lock", false)
	if err != nil {
		if manual {
			return a.failUpdate("另一窗口正在检查更新，稍后请重试。")
		}
		return a.GetUpdateStatus()
	}
	defer lock.Close()
	c := a.readCache()
	settings := a.GetUpdateSettings()
	now := time.Now()
	r := c.Release
	ready := func() UpdateStatus {
		return a.setUpdateStatus(UpdateStatus{State: updateStateReady, LatestVersion: r.Version, Notes: r.Notes, Progress: 100, CheckedAt: c.Checked.Format(time.RFC3339), Message: "新版 " + r.Version + " 已就绪"})
	}
	if r != nil {
		if cmp, err := compareStableVersions(a.version, r.Version); err != nil || cmp >= 0 {
			c.Release = nil
			r = nil
			if err := writeUpdateJSON(a.cachePath(), c); err != nil {
				return a.failUpdate(err.Error())
			}
			os.Remove(a.packagePath())
		}
	}
	if !manual {
		if !settings.AutoUpdateEnabled && r == nil {
			if old := a.GetUpdateStatus(); old.State == updateStateDisabled {
				return old
			}
			return a.setUpdateStatus(UpdateStatus{State: updateStateDisabled})
		}
		if !settings.AutoUpdateEnabled || (!c.Checked.After(now) && now.Sub(c.Checked) < updateInterval) {
			if r != nil && a.osName == "linux" {
				if old := a.GetUpdateStatus(); old.State == updateStateAvailable {
					return old
				}
				return a.setUpdateStatus(UpdateStatus{State: updateStateAvailable, LatestVersion: r.Version, Notes: r.Notes, Message: "请从发布页下载 Linux 版本。"})
			}
			if r != nil && r.Version != c.Skip && !now.Before(c.Later) {
				if s := a.GetUpdateStatus(); s.State == updateStateReady && s.LatestVersion == r.Version {
					return s
				}
				if a.cachedBytes(r) != nil {
					return ready()
				}
			}
			if a.GetUpdateStatus().State == updateStateReady {
				return a.setUpdateStatus(newUpdateStatus(a.version))
			}
			return a.GetUpdateStatus()
		}
	}
	// Persist the attempt across app launches, including offline failures.
	c.Checked = now
	if err := writeUpdateJSON(a.cachePath(), c); err != nil {
		return a.failUpdate(err.Error())
	}
	a.setUpdateStatus(UpdateStatus{State: updateStateChecking, Message: "正在检查更新…"})
	fail := func(err error) UpdateStatus { return a.failUpdate(err.Error()) }
	if _, err := parseStableVersion(a.version); err != nil || len(a.updateKey) != ed25519.PublicKeySize {
		return fail(errors.New("此构建未配置正式更新签名"))
	}
	provider, err := endpoint.New(endpoint.Config{URL: a.releaseAPIURL, HTTPClient: a.updateHTTPClient})
	if err != nil {
		return fail(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), updateCheckTimeout)
	defer cancel()
	r, err = provider.Check(ctx, updater.CheckRequest{CurrentVersion: a.version, Platform: a.osName, Arch: a.archName})
	if err != nil {
		return fail(err)
	}
	if r == nil || (!manual && r.Version == c.Skip) {
		c.Release = nil
		if err = writeUpdateJSON(a.cachePath(), c); err != nil {
			return fail(err)
		}
		os.Remove(a.packagePath())
		return a.setUpdateStatus(UpdateStatus{State: updateStateUpToDate, LatestVersion: a.version, CheckedAt: now.Format(time.RFC3339), Message: "已是最新版本 " + a.version + "。"})
	}
	if cmp, err := compareStableVersions(a.version, r.Version); err != nil || cmp >= 0 {
		return fail(errors.New("更新版本号无效"))
	}
	if a.osName == "linux" {
		c.Release = r
		if err := writeUpdateJSON(a.cachePath(), c); err != nil {
			return fail(err)
		}
		return a.setUpdateStatus(UpdateStatus{State: updateStateAvailable, LatestVersion: r.Version, Notes: r.Notes, Message: "请从发布页下载 Linux 版本。"})
	}
	ext := ".tar.gz"
	if a.osName == "windows" {
		ext = ".zip"
	}
	if r.Artifact.Filename != fmt.Sprintf("md-preview-v%s-%s-%s%s", r.Version, a.osName, a.archName, ext) {
		return fail(errors.New("安装包与当前系统或版本不匹配"))
	}
	if r.Artifact.Size <= 0 || r.Artifact.Size > maxPackage || r.Verification == nil {
		return fail(errors.New("发布包信息无效或缺少签名"))
	}
	if a.cachedBytes(r) == nil {
		ctx, stop := context.WithTimeout(context.Background(), 3*time.Minute)
		defer stop()
		var buf packageBuffer
		last := -1
		progress := func(n, total int64) {
			pct := 0
			if total > 0 {
				pct = int(n * 100 / total)
			}
			if pct != last {
				last = pct
				a.setUpdateStatus(UpdateStatus{State: updateStateDownloading, LatestVersion: r.Version, Notes: r.Notes, Progress: pct, Message: "正在下载更新…"})
			}
		}
		progress(0, 0)
		if err = provider.Download(ctx, r, &buf, progress); err != nil {
			return fail(err)
		}
		if err = a.verifyPackage(r, buf.Bytes()); err != nil {
			return fail(err)
		}
		if err = writeUpdateFile(a.packagePath(), buf.Bytes()); err != nil {
			return fail(err)
		}
	}
	if c.Release == nil || c.Release.Version != r.Version {
		c.Later = time.Time{}
	}
	c.Release = r
	if err = writeUpdateJSON(a.cachePath(), c); err != nil {
		return fail(err)
	}
	return ready()
}

func (a *App) DeferUpdate(version string, skip bool) error {
	lock, err := a.updateLock("download.lock", false)
	if err != nil {
		return err
	}
	defer lock.Close()
	c := a.readCache()
	if c.Release == nil || c.Release.Version != version {
		return errors.New("更新版本已变化，请重新检查")
	}
	if skip {
		c.Skip = version
	} else {
		c.Later = time.Now().Add(updateInterval)
	}
	if err = writeUpdateJSON(a.cachePath(), c); err != nil {
		return err
	}
	a.setUpdateStatus(newUpdateStatus(a.version))
	return nil
}

func (a *App) exitUpdate() *updater.Release {
	settings := a.GetUpdateSettings()
	c := a.readCache()
	if a.osName == "linux" || !settings.InstallOnExit || c.Release == nil || c.Skip == c.Release.Version || time.Now().Before(c.Later) {
		return nil
	}
	if cmp, err := compareStableVersions(a.version, c.Release.Version); err != nil || cmp >= 0 {
		return nil
	}
	return c.Release
}
