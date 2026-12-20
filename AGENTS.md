# md-preview

## Position

Small Go and Wails app for previewing a local Markdown file as rendered GitHub-style HTML.

## Logic

The CLI validates one `.md` or `.markdown` file, starts the Wails desktop app, renders the file with goldmark GFM, footnote and KaTeX math support, sanitizes generated HTML with bluemonday, and serves the React preview surface. When watch mode is enabled, the desktop backend polls the file version and emits reload events after the file changes.

## Constraints

- Bind to `127.0.0.1` by default.
- Keep the project small and dependency-light.
- Prefer established Markdown and HTML sanitization libraries.
- Do not execute arbitrary user-provided script as part of Markdown rendering.
- Keep user documentation in `README.md` and development notes in `CLAUDE.md`.

## Domain Map

| Area | File | Purpose |
| --- | --- | --- |
| CLI entry | `main.go` | Argument parsing, file validation, compatibility flags, Wails app startup |
| Preview styles | `frontend/src/App.css` | Desktop shell, Markdown content, footnotes, themes, transparent syntax token backgrounds, print and frontmatter styling |
| Desktop backend | `app.go` | Wails binding, Markdown rendering, footnote and KaTeX sanitization, file watching, export and print actions |
| Local image assets | `local_assets.go` | Relative image resolution, opaque resource IDs, allowlisted Wails asset responses |
| Frontend shell | `frontend/src/App.tsx` | Preview state, shortcuts, Wiki history, external-link routing, menus and document actions |
| Mermaid helper | `frontend/src/mermaid.ts` | Mermaid initialize, theme mapping, per-block SVG render with error isolation |
| Mermaid type shim | `frontend/src/mermaid-shim.d.ts` | Ambient Mermaid module declaration to avoid TS 5+ syntax in transitive @types |
| Tests | `main_test.go` | CLI parsing, file validation, rendering safety, HTTP behavior |
| User docs | `README.md` | Install, run, options, troubleshooting |
| Dev docs | `CLAUDE.md` | Implementation notes and verification commands |

## Verification

Use the project skill [verify-md-preview](.agents/skills/verify-md-preview/SKILL.md).
Run `go run ./scripts/verify` for build, unit and headless UI checks. Use
`-offline` for build and unit checks alone and `-replay DIR` for saved native
evidence. Never activate a window on a shared desktop. Reserve
`-require-desktop` for a dedicated macOS test desktop explicitly marked by its
operator. Never set the isolation marker to bypass the guard. Report evidence
and skipped checks. Headless tests and replay cannot establish live native behavior.

<!-- SPECKIT START -->
For additional context about technologies to be used, project structure,
shell commands, and other important information, read the current plan
at specs/006-mac-fullscreen-quit-shortcut/plan.md
<!-- SPECKIT END -->
