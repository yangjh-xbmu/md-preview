// INPUT: CLI config, Markdown files, Wails runtime, goldmark, bluemonday, YAML frontmatter, local image registry.
// OUTPUT: Wails-bound preview application, sanitized rendered HTML, local image assets, export and print actions.
// POS: Desktop app backend and Markdown rendering core for md-preview.
package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"html"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/FurqanSoftware/goldmark-katex"
	"github.com/microcosm-cc/bluemonday"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/parser"
	gfmhtml "github.com/yuin/goldmark/renderer/html"
	"github.com/yuin/goldmark/text"
	"go.abhg.dev/goldmark/wikilink"
	"gopkg.in/yaml.v3"
)

type PreviewPayload struct {
	source      string
	Review      *ReviewStatus `json:"review,omitempty"`
	FilePath    string        `json:"filePath"`
	Sequence    uint64        `json:"sequence"`
	HTML        string        `json:"html"`
	Version     string        `json:"version"`
	RenderedAt  string        `json:"renderedAt"`
	Error       string        `json:"error,omitempty"`
	Frontmatter any           `json:"frontmatter,omitempty"`
}

const watchInterval = time.Second

var checkboxPolicy = regexp.MustCompile(`^checkbox$`)

var frontmatterRe = regexp.MustCompile(`^---\r?\n([\s\S]*?)\r?\n---\r?\n`)

var utf8BOM = []byte{0xEF, 0xBB, 0xBF}

var footnoteIDPolicy = regexp.MustCompile(`^fn(ref[0-9]*)?:[^\s"'<>]+$`)

var footnoteClassPolicy = regexp.MustCompile(`^(footnotes|footnote-ref|footnote-backref)$`)

var footnoteRolePolicy = regexp.MustCompile(`^doc-(noteref|endnotes|backlink)$`)

func extractFrontmatter(source []byte) (any, []byte) {
	source = bytes.TrimPrefix(source, utf8BOM)

	matches := frontmatterRe.FindSubmatch(source)
	if len(matches) < 2 {
		return nil, source
	}

	var data map[string]any
	if err := yaml.Unmarshal(matches[1], &data); err != nil {
		return nil, source
	}

	return data, source[len(matches[0]):]
}

// App is bound into Wails and provides preview payloads to the frontend.
type App struct {
	desktop *application.App
	window  *application.WebviewWindow
	cfg     config
	md      goldmark.Markdown
	policy  *bluemonday.Policy

	reviewDir    string
	review       reviewSession
	lastStateKey previewKey
	sequence     uint64
	stateMu      sync.Mutex
	fileMu       sync.RWMutex
	theme        string
	themeMu      sync.RWMutex
	localAssets  map[string]string

	updateMu           sync.Mutex
	updateStatus       UpdateStatus
	updateSettingsPath string
	updateStagingDir   string
	updateHTTPClient   *http.Client
	releaseAPIURL      string
	version            string
	osName             string
	archName           string
	updateOperation    sync.Mutex
	updateKey          []byte
	updateSession      *os.File
	resume             string
	runningBinary      os.FileInfo
}

const exportHTMLTemplate = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>%s</title>
<style>
  :root {
    color-scheme: light dark;
  }

  * {
    box-sizing: border-box;
  }

  body {
    margin: 0;
    padding: 2rem;
    min-height: 100vh;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }

  .markdown-body {
    max-width: 980px;
    margin: 0 auto;
    padding: 0;
  }

  .markdown-body,
  .markdown-body a,
  .markdown-body code,
  .markdown-body pre {
    color: #24292f;
    background: #fff;
  }

  .markdown-body p,
  .markdown-body ul,
  .markdown-body ol,
  .markdown-body blockquote,
  .markdown-body table {
    margin-top: 0;
    margin-bottom: 1rem;
  }

  .markdown-body a {
    color: #0969da;
    text-decoration: none;
  }

  .markdown-body a:hover {
    text-decoration: underline;
  }

  .markdown-body pre,
  .markdown-body code {
    font-family: ui-monospace, SFMono-Regular, SF Mono, Menlo, Monaco, Consolas, Liberation Mono, Courier New, monospace;
  }

  .markdown-body pre {
    padding: 1rem;
    border-radius: 0.5rem;
    overflow: auto;
    border: 1px solid #d0d7de;
    background: #f6f8fa;
    margin-bottom: 1rem;
  }

  .markdown-body pre[class*="language-"],
  .markdown-body code[class*="language-"],
  .markdown-body pre[class*="language-"] *,
  .markdown-body code[class*="language-"] * {
    text-shadow: none;
  }

  .markdown-body pre[class*="language-"] {
    background: #f6f8fa;
    border: 1px solid #d0d7de;
    box-shadow: none;
  }

  .markdown-body .line-numbers .line-numbers-rows {
    border-right-color: #d0d7de;
    letter-spacing: 0;
  }

  .markdown-body .line-numbers-rows > span:before {
    color: #6e7781;
    text-shadow: none;
  }

  .markdown-body hr {
    border: 0;
    border-top: 1px solid #d8dee4;
    margin: 1.5rem 0;
  }

  .markdown-body.theme-github-dark,
  .markdown-body.theme-github-dark a,
  .markdown-body.theme-github-dark code,
  .markdown-body.theme-github-dark pre {
    color: #c9d1d9;
    background: #0d1117;
  }

  .markdown-body.theme-github-dark {
    color: #c9d1d9;
  }

  .markdown-body.theme-github-dark a {
    color: #58a6ff;
  }

  .markdown-body.theme-github-dark pre {
    border-color: #30363d;
    background: #161b22;
  }

  .markdown-body.theme-github-dark pre[class*="language-"] {
    background: #161b22;
    border-color: #30363d;
  }

  .markdown-body.theme-github-dark .line-numbers .line-numbers-rows {
    border-right-color: #30363d;
  }

  .markdown-body.theme-github-dark .line-numbers-rows > span:before {
    color: #8b949e;
  }

  .markdown-body.theme-github-sepia,
  .markdown-body.theme-github-sepia a,
  .markdown-body.theme-github-sepia code,
  .markdown-body.theme-github-sepia pre {
    color: #5f4b32;
    background: #f7efdd;
  }

  .markdown-body.theme-github-sepia {
    color: #5f4b32;
  }

  .markdown-body.theme-github-sepia a {
    color: #8a5f1f;
  }

  .markdown-body.theme-github-sepia pre {
    border: 1px solid rgba(132, 102, 56, 0.35);
    background: #ead5a7;
  }

  .markdown-body.theme-github-sepia pre[class*="language-"] {
    background: #ead5a7;
    border-color: rgba(132, 102, 56, 0.35);
  }

  .markdown-body.theme-github-sepia .line-numbers .line-numbers-rows {
    border-right-color: rgba(132, 102, 56, 0.35);
  }

  .markdown-body.theme-github-sepia .line-numbers-rows > span:before {
    color: #7a6544;
  }

  .markdown-body table {
    border-collapse: collapse;
    width: 100%%;
    margin-bottom: 1rem;
  }

  .markdown-body th,
  .markdown-body td {
    border: 1px solid #d8dee4;
    padding: 0.5rem;
  }

  .markdown-body .footnotes {
    border-top: 1px solid #d0d7de;
    color: #4b5563;
    font-size: 0.875rem;
    line-height: 1.65;
    margin-top: 2rem;
    padding-top: 1.15rem;
  }

  .markdown-body .footnotes hr {
    display: none;
  }

  .markdown-body .footnotes ol {
    margin: 0;
    padding-left: 1.5rem;
  }

  .markdown-body .footnotes li {
    border-radius: 0.375rem;
    padding: 0.2rem 0.45rem;
  }

  .markdown-body .footnotes li::marker {
    color: #6b7280;
    font-weight: 600;
  }

  .markdown-body .footnotes li p {
    margin: 0;
  }

  .markdown-body .footnotes li:target {
    background: #edf5ff;
    box-shadow: inset 3px 0 0 #0969da;
    color: #1f2937;
    outline: none;
  }

  .markdown-body .footnote-ref,
  .markdown-body .footnote-backref {
    font-weight: 600;
    text-decoration: none;
  }

  .markdown-body.theme-github-dark .footnotes {
    border-top-color: #30363d;
    color: #adbac7;
  }

  .markdown-body.theme-github-dark .footnotes li::marker {
    color: #8b949e;
  }

  .markdown-body.theme-github-dark .footnotes li:target {
    background: #1f2937;
    box-shadow: inset 3px 0 0 #58a6ff;
    color: #dbeafe;
  }

  .markdown-body.theme-github-sepia .footnotes {
    border-top-color: #c4aa70;
    color: #5f4b32;
  }

  .markdown-body.theme-github-sepia .footnotes li::marker {
    color: #8a6f3c;
  }

  .markdown-body.theme-github-sepia .footnotes li:target {
    background: #efe0bd;
    box-shadow: inset 3px 0 0 #8a5f1f;
    color: #3f2f18;
  }

  .md-mermaid {
    margin: 1rem 0;
    text-align: center;
    overflow-x: auto;
    padding: 0.5rem 0;
  }

  .md-mermaid svg {
    max-width: 100%%;
    height: auto;
  }

  .md-mermaid-error {
    border: 1px dashed #d0d7de;
    border-radius: 0.375rem;
    background: #f6f8fa;
    color: #cf222e;
    font-family: ui-monospace, SFMono-Regular, SF Mono, Menlo, Monaco, Consolas, monospace;
    font-size: 0.85rem;
    padding: 0.75rem 1rem;
    text-align: left;
    white-space: pre-wrap;
  }

  .markdown-body.theme-github-dark .md-mermaid-error {
    border-color: #30363d;
    background: #161b22;
    color: #ff7b72;
  }

  .markdown-body.theme-github-sepia .md-mermaid-error {
    border-color: rgba(160, 132, 90, 0.45);
    background: #efe0c8;
    color: #9b2c2c;
  }

  .markdown-body.theme-github-sepia .md-mermaid {
    background: rgba(234, 213, 167, 0.35);
    border-radius: 0.5rem;
  }

  /* Exported files ship no KaTeX CSS or fonts; fall back to native MathML. */
  .katex-display {
    margin: 1em 0;
    text-align: center;
  }

  .katex-html {
    display: none;
  }
</style>
<script defer src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"></script>
<script>
  window.addEventListener('DOMContentLoaded', function () {
    if (typeof window.mermaid === 'undefined') return;
    var blocks = document.querySelectorAll('pre > code.language-mermaid');
    if (!blocks.length) return;
    window.mermaid.initialize({
      startOnLoad: false,
      theme: '%s',
      securityLevel: 'strict'
    });
    blocks.forEach(function (codeBlock, index) {
      var pre = codeBlock.parentElement;
      if (!pre) return;
      var source = codeBlock.textContent || '';
      var container = document.createElement('div');
      container.className = 'md-mermaid';
      container.setAttribute('role', 'img');
      container.textContent = source;
      var id = 'md-mermaid-svg-' + index + '-' + Date.now();
      window.mermaid.render(id, source).then(function (result) {
        container.innerHTML = result.svg;
        pre.replaceWith(container);
      }).catch(function (err) {
        container.className = 'md-mermaid md-mermaid-error';
        container.setAttribute('role', 'alert');
        var msg = (err && (err.message || err.str)) || String(err);
        container.textContent = 'Mermaid render failed: ' + msg;
        pre.replaceWith(container);
      });
    });
  });
</script>
</head>
<body>
<article class="markdown-body theme-%s">%s</article>
</body>
</html>`

func normalizeDocumentPath(path string) (string, error) {
	absPath, err := filepath.Abs(path)
	if err != nil {
		return "", fmt.Errorf("cannot resolve file path: %w", err)
	}
	realDir, err := filepath.EvalSymlinks(filepath.Dir(absPath))
	if err != nil {
		return "", fmt.Errorf("cannot resolve Markdown directory: %w", err)
	}
	return filepath.Join(realDir, filepath.Base(absPath)), nil
}

// NewApp creates a new App application struct.
func NewApp(cfg config) (*App, error) {
	if cfg.File != "" {
		normalizedPath, err := normalizeDocumentPath(cfg.File)
		if err != nil {
			return nil, err
		}
		cfg.File = normalizedPath
	}
	app := &App{
		cfg:    cfg,
		md:     newRenderer(),
		policy: markdownPolicy(),
		theme:  "github-light",
	}
	if cfg.Review {
		if dir, err := os.UserConfigDir(); err == nil && dir != "" {
			app.reviewDir = filepath.Join(dir, "md-preview", "review")
		}
	}
	app.initUpdateDefaults()
	return app, nil
}

func (a *App) startup(ctx context.Context) {
	signalMacUpdateReady()
	go a.watchForChanges(ctx, func(payload PreviewPayload) {
		a.desktop.Event.Emit("markdown-updated", payload)
	})
	if automaticUpdateBuild(a.version) {
		go a.scheduleUpdates(ctx)
	}
}

// LoadMarkdown loads the target file and returns rendered HTML.
func (a *App) LoadMarkdown() PreviewPayload {
	return a.refresh("", nil)
}

// CurrentVersion returns file change fingerprint.
func (a *App) CurrentVersion() string {
	source, err := readSource(a.currentFilePath())
	if err != nil {
		return ""
	}
	return sourceVersion(source)
}

// SetFile updates the target markdown path and reloads the preview.
func (a *App) SetFile(path string) PreviewPayload {
	path = strings.TrimSpace(path)
	if path == "" {
		return errorPayload("", "No file path provided.")
	}

	absPath, err := filepath.Abs(path)
	if err != nil {
		return errorPayload("", fmt.Sprintf("cannot resolve file path: %v", err))
	}

	if err := validateMarkdownFile(absPath); err != nil {
		return errorPayload("", err.Error())
	}

	normalizedPath, err := normalizeDocumentPath(absPath)
	if err != nil {
		return errorPayload("", err.Error())
	}
	return a.refresh(normalizedPath, nil)
}

// findVaultOrWorkspaceRoot walks up the directory tree looking for an Obsidian vault
// (marked by a .obsidian directory) or a Git workspace (marked by a .git directory).
func findVaultOrWorkspaceRoot(startDir string) string {
	curr := filepath.Clean(startDir)
	// First pass: look specifically for Obsidian vault root (.obsidian)
	for {
		if fi, err := os.Stat(filepath.Join(curr, ".obsidian")); err == nil && fi.IsDir() {
			return curr
		}
		parent := filepath.Dir(curr)
		if parent == curr {
			break
		}
		curr = parent
	}

	// Second pass: fallback to Git workspace root (.git)
	curr = filepath.Clean(startDir)
	for {
		if _, err := os.Stat(filepath.Join(curr, ".git")); err == nil {
			return curr
		}
		parent := filepath.Dir(curr)
		if parent == curr {
			break
		}
		curr = parent
	}

	return ""
}

// ResolveWikiLink resolves a wiki link href to an absolute .md file path.
// It complies with Obsidian's link resolution rules:
// 1. Path relative to current file's directory.
// 2. Vault/workspace-relative path (e.g. [[20_Library/理论/分布式认知]]).
// 3. Bare-title / shortest-path lookup across the vault (e.g. [[分布式认知]]).
// Returns empty string if the target file does not exist or is not a Markdown file.
func (a *App) ResolveWikiLink(href string) string {
	href = strings.TrimSpace(href)
	if href == "" {
		return ""
	}

	decoded, err := url.PathUnescape(href)
	if err != nil {
		decoded = href
	}

	ext := strings.ToLower(filepath.Ext(decoded))
	switch ext {
	case ".html", ".htm":
		decoded = decoded[:strings.LastIndex(decoded, ".")] + ".md"
	case "", ".md", ".markdown":
		if ext == "" {
			decoded += ".md"
		}
	default:
		return ""
	}

	current := a.currentFilePath()
	if current == "" {
		return ""
	}

	currentDir := filepath.Dir(current)
	resolveCandidate := func(candidate string) string {
		absPath, err := filepath.Abs(candidate)
		if err != nil || validateMarkdownFile(absPath) != nil {
			return ""
		}
		normalizedPath, err := normalizeDocumentPath(absPath)
		if err != nil {
			return ""
		}
		return normalizedPath
	}

	// Attempt 1: Relative to current file's directory
	if resolved := resolveCandidate(filepath.Join(currentDir, decoded)); resolved != "" {
		return resolved
	}

	// Attempt 2: Vault/workspace-relative resolution (Obsidian vault root)
	root := findVaultOrWorkspaceRoot(currentDir)
	if root != "" {
		// 2a. Direct vault-relative path: e.g. [[20_Library/理论/分布式认知]]
		if resolved := resolveCandidate(filepath.Join(root, decoded)); resolved != "" {
			return resolved
		}

		// 2b. Bare file name / shortest-path search across vault (e.g. [[分布式认知]])
		targetBase := filepath.Base(decoded)
		var foundPath string
		_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() {
				name := d.Name()
				if strings.HasPrefix(name, ".") || name == "node_modules" {
					return filepath.SkipDir
				}
				return nil
			}

			if strings.EqualFold(d.Name(), targetBase) {
				cleanRel, relErr := filepath.Rel(root, path)
				if relErr == nil {
					cleanRelSlash := filepath.ToSlash(cleanRel)
					decodedSlash := filepath.ToSlash(decoded)
					// If decoded contained directory components (e.g. "理论/分布式认知.md"),
					// ensure the found path ends with those components.
					if strings.HasSuffix(strings.ToLower(cleanRelSlash), strings.ToLower(decodedSlash)) {
						foundPath = path
						return fs.SkipAll
					}
				}
				// If decoded was a bare filename with no directory components, match directly.
				if filepath.Base(decoded) == decoded {
					foundPath = path
					return fs.SkipAll
				}
			}
			return nil
		})

		if foundPath != "" {
			if resolved := resolveCandidate(foundPath); resolved != "" {
				return resolved
			}
		}
	}

	return ""
}

// SetTheme updates the active preview theme and notifies the frontend.
func (a *App) SetTheme(theme string) string {
	next := sanitizeTheme(theme)
	a.themeMu.Lock()
	a.theme = next
	a.themeMu.Unlock()

	if a.desktop != nil {
		a.desktop.Event.Emit("theme-changed", next)
	}
	return next
}

func (a *App) CurrentTheme() string {
	return a.currentTheme()
}

// OpenMarkdownFile shows a native file picker and loads the selected Markdown file.
func (a *App) OpenMarkdownFile() PreviewPayload {
	if a.desktop == nil {
		return errorPayload("", "Application is not ready yet.")
	}

	current := a.currentFilePath()
	defaultDir := ""
	if current != "" {
		defaultDir = filepath.Dir(current)
	}

	selected, err := a.desktop.Dialog.OpenFileWithOptions(&application.OpenFileDialogOptions{
		CanChooseFiles: true,
		Window:         a.window,
		Title:          "Open Markdown File",
		Directory:      defaultDir,
		Filters: []application.FileFilter{
			{DisplayName: "Markdown Files (*.md;*.markdown)", Pattern: "*.md;*.markdown"},
		},
	}).PromptForSingleSelection()
	if err != nil {
		return errorPayload(current, fmt.Sprintf("cannot open file dialog: %v", err))
	}
	if strings.TrimSpace(selected) == "" {
		if current == "" {
			return PreviewPayload{}
		}
		return a.refresh("", nil)
	}

	return a.SetFile(selected)
}

func (a *App) ExportHTMLWithDialog() (string, error) {
	if a.desktop == nil {
		return "", fmt.Errorf("application is not ready yet")
	}

	current := a.currentFilePath()
	if current == "" {
		return "", fmt.Errorf("open a Markdown file before exporting")
	}

	defaultDir := filepath.Dir(current)
	defaultName := strings.TrimSuffix(filepath.Base(current), filepath.Ext(current)) + "-preview.html"
	selected, err := a.desktop.Dialog.SaveFileWithOptions(&application.SaveFileDialogOptions{
		Window:               a.window,
		Title:                "Export HTML",
		Directory:            defaultDir,
		Filename:             defaultName,
		CanCreateDirectories: true,
		Filters: []application.FileFilter{
			{DisplayName: "HTML Files (*.html)", Pattern: "*.html"},
		},
	}).PromptForSingleSelection()
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(selected) == "" {
		return "", nil
	}

	saved, err := a.ExportHTML(selected, a.currentTheme())
	if err != nil {
		return "", err
	}
	a.desktop.Event.Emit("status-message", "Exported HTML to: "+saved)
	return saved, nil
}

func (a *App) watchForChanges(ctx context.Context, emit func(PreviewPayload)) {
	if !a.cfg.Watch {
		a.refresh("", emit)
		return
	}
	ticker := time.NewTicker(watchInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			a.refresh("", emit)
		case <-ctx.Done():
			return
		}
	}
}

// Serialize preview reads and publication. A failed switch never replaces the
// current document. Direct calls return their result, only polling emits it.
func (a *App) refresh(target string, emit func(PreviewPayload)) PreviewPayload {
	a.stateMu.Lock()
	defer a.stateMu.Unlock()
	path := target
	if path == "" {
		path = a.currentFilePath()
	}
	payload, assets := a.renderMarkdownPayload(path, true)
	if payload.Error != "" && target != "" {
		return payload
	}
	if payload.Error == "" {
		a.fileMu.Lock()
		a.cfg.File = path
		a.localAssets = assets
		a.fileMu.Unlock()
		if a.desktop != nil && path != a.lastStateKey.path {
			a.window.SetTitle(filepath.Base(path))
		}
	}
	if a.cfg.Review {
		a.observeReview(&payload, target != "")
	}
	key := stateSignature(payload)
	if emit == nil || key != a.lastStateKey {
		a.sequence++
		payload.Sequence = a.sequence
		a.lastStateKey = key
		if emit != nil {
			emit(payload)
		}
	}
	return payload
}

func readSource(path string) ([]byte, error) {
	source, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if bytes.Contains(source, []byte("\r")) {
		source = bytes.ReplaceAll(source, []byte("\r\n"), []byte("\n"))
		source = bytes.ReplaceAll(source, []byte("\r"), []byte("\n"))
	}
	return source, nil
}

func sourceVersion(source []byte) string {
	return fmt.Sprintf("%x", sha256.Sum256(source))
}

func (a *App) renderMarkdownPayload(filePath string, rewriteLocalImages bool) (PreviewPayload, map[string]string) {
	if filePath == "" {
		return errorPayload("", "No Markdown file path configured. Run with md-preview <file.md>."), nil
	}

	source, err := readSource(filePath)
	if err != nil {
		return errorPayload(filePath, fmt.Sprintf("cannot read Markdown file: %v", err)), nil
	}

	var snapshot string
	if a.cfg.Review {
		if !utf8.Valid(source) {
			return errorPayload(filePath, "Review requires UTF-8 Markdown."), nil
		}
		snapshot = string(source)
	}
	fm, body := extractFrontmatter(source)
	if fm != nil {
		if _, err := json.Marshal(fm); err != nil {
			return errorPayload(filePath, fmt.Sprintf("cannot encode Markdown frontmatter: %v", err)), nil
		}
	}

	document := a.md.Parser().Parse(text.NewReader(body))
	localAssets := map[string]string(nil)
	if rewriteLocalImages {
		localAssets = rewriteLocalImageDestinations(document, filePath)
	}

	var rendered strings.Builder
	if err := a.md.Renderer().Render(&byteBuffer{builder: &rendered}, body, document); err != nil {
		return errorPayload(filePath, fmt.Sprintf("cannot render Markdown: %v", err)), nil
	}

	return PreviewPayload{
		source:      snapshot,
		FilePath:    filePath,
		HTML:        a.policy.Sanitize(rendered.String()),
		Version:     sourceVersion(source),
		RenderedAt:  time.Now().Format(time.RFC3339),
		Frontmatter: fm,
	}, localAssets
}

func (a *App) ExportHTML(path string, theme string) (string, error) {
	payload, _ := a.renderMarkdownPayload(a.currentFilePath(), false)
	if payload.Error != "" {
		return "", fmt.Errorf("cannot export Markdown: %s", payload.Error)
	}

	target, err := resolveExportPath(payload.FilePath, path)
	if err != nil {
		return "", err
	}

	body := payload.HTML
	themeClass := sanitizeTheme(theme)
	mermaidTheme := "default"
	if themeClass == "github-dark" {
		mermaidTheme = "dark"
	}
	title := html.EscapeString(filepath.Base(payload.FilePath))
	output := fmt.Sprintf(exportHTMLTemplate, title, mermaidTheme, themeClass, body)

	if err := os.WriteFile(target, []byte(output), 0o644); err != nil {
		return "", fmt.Errorf("failed to write export file: %w", err)
	}
	return target, nil
}

func (a *App) ExportMarkdown(path string) (string, error) {
	return a.ExportHTML(path, "github-light")
}

func (a *App) PrintPreview() {
	_ = a.window.Print()
}

func resolveExportPath(sourcePath, requestedPath string) (string, error) {
	target := strings.TrimSpace(requestedPath)
	if target == "" {
		dir := filepath.Dir(sourcePath)
		name := filepath.Base(sourcePath)
		target = filepath.Join(dir, strings.TrimSuffix(name, filepath.Ext(name))+"-preview.html")
	}

	target = filepath.Clean(target)
	if filepath.Ext(target) == "" {
		target = target + ".html"
	}

	absPath, err := filepath.Abs(target)
	if err != nil {
		return "", fmt.Errorf("cannot resolve output path: %w", err)
	}

	if info, err := os.Stat(absPath); err == nil && info.IsDir() {
		return "", fmt.Errorf("output path is a directory: %s", absPath)
	}

	parent := filepath.Dir(absPath)
	if parentInfo, err := os.Stat(parent); err != nil {
		if os.IsNotExist(err) {
			return "", fmt.Errorf("output directory does not exist: %s", parent)
		}
		return "", fmt.Errorf("cannot access output directory %s: %w", parent, err)
	} else if !parentInfo.IsDir() {
		return "", fmt.Errorf("output directory is not a directory: %s", parent)
	}

	return absPath, nil
}

func sanitizeTheme(theme string) string {
	switch strings.ToLower(strings.TrimSpace(theme)) {
	case "github-dark", "github-sepia":
		return theme
	default:
		return "github-light"
	}
}

type byteBuffer struct {
	builder *strings.Builder
}

func (b *byteBuffer) Write(p []byte) (int, error) {
	return b.builder.WriteString(string(p))
}

type previewKey struct {
	path, html, version, message string
	review                       ReviewStatus
}

func stateSignature(state PreviewPayload) previewKey {
	key := previewKey{path: state.FilePath, html: state.HTML, version: state.Version, message: state.Error}
	if state.Review != nil {
		key.review = *state.Review
	}
	return key
}

func (a *App) currentFilePath() string {
	a.fileMu.RLock()
	defer a.fileMu.RUnlock()
	return a.cfg.File
}

func (a *App) currentTheme() string {
	a.themeMu.RLock()
	defer a.themeMu.RUnlock()
	return a.theme
}

func errorPayload(filePath, message string) PreviewPayload {
	return PreviewPayload{
		FilePath: filePath,
		Error:    message,
	}

}

func newRenderer() goldmark.Markdown {
	return goldmark.New(
		goldmark.WithExtensions(extension.GFM, extension.Footnote, &wikilink.Extender{}, &katex.Extender{}),
		goldmark.WithParserOptions(parser.WithAutoHeadingID()),
		goldmark.WithRendererOptions(gfmhtml.WithXHTML()),
	)
}

// KaTeX renders math as nested spans with metric styles, a MathML tree, and
// inline SVG for radicals. Allow exactly that vocabulary so sanitized output
// keeps the rendered formula intact.
var katexClassPolicy = regexp.MustCompile(`^[A-Za-z0-9 _.-]+$`)

var katexStylePolicy = regexp.MustCompile(`^-?[0-9.]+(em|%)?$`)

var katexMathMLElements = []string{
	"math", "semantics", "annotation", "mrow", "mi", "mo", "mn", "mtext",
	"mspace", "msup", "msub", "msubsup", "mfrac", "msqrt", "mroot",
	"mstyle", "merror", "mpadded", "mphantom", "menclose",
	"mover", "munder", "munderover", "mtable", "mtr", "mtd",
}

func markdownPolicy() *bluemonday.Policy {
	policy := bluemonday.UGCPolicy()
	policy.AllowElements("input")
	policy.AllowAttrs("type").Matching(checkboxPolicy).OnElements("input")
	policy.AllowAttrs("checked", "disabled").OnElements("input")
	policy.AllowAttrs("class").Matching(regexp.MustCompile(`^language-[A-Za-z0-9_-]+$`)).OnElements("code")
	policy.AllowAttrs("id").Matching(footnoteIDPolicy).OnElements("sup", "li")
	policy.AllowAttrs("class").Matching(footnoteClassPolicy).OnElements("a", "div")
	policy.AllowAttrs("role").Matching(footnoteRolePolicy).OnElements("a", "div")

	// KaTeX span soup: classes, metric inline styles, aria-hidden.
	policy.AllowAttrs("class").Matching(katexClassPolicy).OnElements("span")
	policy.AllowAttrs("aria-hidden").Matching(regexp.MustCompile(`^true$`)).OnElements("span")
	policy.AllowStyles("top", "height", "width", "min-width",
		"margin-left", "margin-right", "padding-left", "padding-right",
		"vertical-align").Matching(katexStylePolicy).OnElements("span")

	// MathML tree inside .katex-mathml.
	policy.AllowElements(katexMathMLElements...)
	policy.AllowAttrs("xmlns").Matching(regexp.MustCompile(`^http://www\.w3\.org/1998/Math/MathML$`)).OnElements("math")
	policy.AllowAttrs("display").Matching(regexp.MustCompile(`^(block|inline)$`)).OnElements("math")
	policy.AllowAttrs("encoding").Matching(regexp.MustCompile(`^application/x-tex$`)).OnElements("annotation")
	policy.AllowAttrs("stretchy", "separator", "accent").Matching(regexp.MustCompile(`^(true|false)$`)).OnElements("mo", "mover", "munder", "munderover")
	policy.AllowAttrs("lspace", "rspace", "width", "depth", "height").Matching(katexStylePolicy).OnElements("mspace", "mpadded")
	policy.AllowAttrs("notation").Matching(regexp.MustCompile(`^[a-z ]+$`)).OnElements("menclose")
	policy.AllowAttrs("mathvariant").Matching(regexp.MustCompile(`^[a-z-]+$`)).OnElements("mi", "mstyle")
	policy.AllowAttrs("columnalign").Matching(regexp.MustCompile(`^[a-z ]+$`)).OnElements("mtable", "mtr", "mtd")

	// Inline SVG used for radicals and stretchy delimiters.
	policy.AllowElements("svg", "path")
	policy.AllowAttrs("xmlns").Matching(regexp.MustCompile(`^http://www\.w3\.org/2000/svg$`)).OnElements("svg")
	policy.AllowAttrs("width", "height").Matching(regexp.MustCompile(`^[0-9.]+em$`)).OnElements("svg")
	policy.AllowAttrs("viewBox").Matching(regexp.MustCompile(`^[0-9. ]+$`)).OnElements("svg")
	policy.AllowAttrs("preserveAspectRatio").Matching(regexp.MustCompile(`^[A-Za-z ]+$`)).OnElements("svg")
	policy.AllowAttrs("d").Matching(regexp.MustCompile(`^[MmLlHhVvCcSsZz0-9.,\s-]+$`)).OnElements("path")
	return policy
}
