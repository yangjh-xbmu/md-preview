// INPUT: CLI arguments, embedded frontend assets, Markdown file paths, Wails runtime.
// OUTPUT: Validated desktop application startup with embedded and local preview assets.
// POS: CLI entry point and Wails application bootstrap for md-preview.
package main

import (
	"embed"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

//go:embed all:frontend/dist
var assets embed.FS

var errHelp = errors.New("help requested")

type config struct {
	File   string
	Watch  bool
	Review bool
	// Compatibility flag from the original implementation.
	// It is ignored in Wails mode, which is now the default desktop path.
	UseBrowser bool
}

func main() {
	if err := run(os.Args[1:], os.Stdout, os.Stderr); err != nil {
		if errors.Is(err, errHelp) {
			return
		}
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string, stdout, stderr io.Writer) error {
	cfg, err := parseArgs(args, stdout)
	if err != nil {
		if errors.Is(err, errHelp) {
			return err
		}
		return err
	}

	if cfg.File != "" {
		if err := validateMarkdownFile(cfg.File); err != nil {
			fmt.Fprintln(stderr, err)
			cfg.File = ""
		}
	}

	if cfg.UseBrowser {
		fmt.Fprintln(stderr, "warning: --browser is retained for compatibility and will run desktop mode")
	}

	app, err := NewApp(cfg)
	if err != nil {
		return err
	}
	return runDesktopApp(app)
}

func parseArgs(args []string, output io.Writer) (config, error) {
	cfg := config{
		Watch: true,
	}

	fs := flag.NewFlagSet("md-preview", flag.ContinueOnError)
	fs.SetOutput(output)
	fs.BoolVar(&cfg.Review, "review", false, "store a private local review baseline for each opened file")
	fs.BoolVar(&cfg.Watch, "watch", cfg.Watch, "watch file changes")
	fs.BoolVar(&cfg.UseBrowser, "browser", false, "kept for compatibility, still launches desktop app")
	fs.Usage = func() {
		_, _ = fmt.Fprintln(output, "Usage: md-preview [--browser] [--watch=false] [--review] <file.md>")
	}

	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return cfg, errHelp
		}
		return cfg, err
	}

	if fs.NArg() != 1 {
		if fs.NArg() == 0 {
			return cfg, nil
		}
		fs.Usage()
		return cfg, fmt.Errorf("expected exactly one Markdown file")
	}

	cfg.File = fs.Arg(0)
	return cfg, nil
}

func validateMarkdownFile(path string) error {
	if path == "" {
		return nil
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return fmt.Errorf("cannot resolve file path: %w", err)
	}
	info, err := os.Stat(abs)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("file does not exist: %s", path)
		}
		return fmt.Errorf("cannot read file %s: %w", path, err)
	}
	if info.IsDir() {
		return fmt.Errorf("expected a Markdown file, got directory: %s", path)
	}

	ext := strings.ToLower(filepath.Ext(abs))
	if ext != ".md" && ext != ".markdown" {
		return fmt.Errorf("unsupported file extension %q, expected .md or .markdown", ext)
	}
	return nil
}

func runDesktopApp(app *App) error {
	userDataDir := filepath.Join(os.TempDir(), "md-preview-webview2")
	_ = os.MkdirAll(userDataDir, 0o755)

	return newDesktopApp(app, userDataDir).Run()
}

func desktopAssets(app *App) http.Handler {
	mux := http.NewServeMux()
	mux.Handle(localAssetPrefix, newLocalAssetHandler(app))
	mux.Handle("/", application.BundledAssetFileServer(assets))
	return mux
}

func newDesktopApp(app *App, userDataDir string) *application.App {
	desktop := application.New(application.Options{
		Name:     "md-preview",
		Services: []application.Service{application.NewService(app)},
		Assets:   application.AssetOptions{Handler: desktopAssets(app)},
		Mac:      application.MacOptions{ApplicationShouldTerminateAfterLastWindowClosed: true},
		Windows:  application.WindowsOptions{WebviewUserDataPath: userDataDir, AdditionalBrowserArgs: []string{"--disable-gpu"}},
	})
	app.resume = os.Getenv("MD_PREVIEW_RESUME")
	os.Unsetenv("MD_PREVIEW_RESUME")
	app.desktop = desktop
	if automaticUpdateBuild(app.version) {
		app.updateSession, _ = app.updateLease(true)
		desktop.OnShutdown(app.onUpdateExit)
	}
	app.window = desktop.Window.NewWithOptions(application.WebviewWindowOptions{
		Title: "md-preview", Width: 1280, Height: 840, URL: "/", EnableFileDrop: true,
		BackgroundColour: application.NewRGB(14, 17, 22),
	})
	app.installMenu()
	start := sync.OnceFunc(func() { app.startup(desktop.Context()) })
	app.window.OnWindowEvent(events.Common.WindowRuntimeReady, func(*application.WindowEvent) { start() })
	app.window.OnWindowEvent(events.Common.WindowFilesDropped, func(event *application.WindowEvent) {
		desktop.Event.Emit("files-dropped", event.Context().DroppedFiles())
	})
	return desktop
}
