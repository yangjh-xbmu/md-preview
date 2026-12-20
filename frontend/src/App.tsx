// INPUT: Wails runtime bindings, rendered Markdown payloads, preview interactions, and theme state.
// OUTPUT: Desktop Markdown preview UI with safe external-link routing and document navigation.
// POS: Main React application shell for the md-preview Wails frontend.
import { useEffect, useRef, useState } from "react";
import { Application, Browser, Clipboard, Events, Window } from "/wails/runtime.js";
import {
	CheckForUpdates,
	ExportHTMLWithDialog,
	GetUpdateSettings,
	GetUpdateStatus,
	InstallStagedUpdate,
	LoadMarkdown,
	OpenMarkdownFile,
	PrintPreview,
	ResolveWikiLink,
	SetAutoUpdateEnabled,
	SetFile,
	SetTheme,
} from "../bindings/github.com/yangjh-xbmu/md-preview/app";
import "github-markdown-css/github-markdown.css";
import Prism from "prismjs";
import "prismjs/components/prism-markup";
import "prismjs/components/prism-clike";
import "prismjs/components/prism-c";
import "prismjs/components/prism-cpp";
import "prismjs/components/prism-css";
import "prismjs/components/prism-go";
import "prismjs/components/prism-json";
import "prismjs/components/prism-javascript";
import "prismjs/components/prism-python";
import "prismjs/components/prism-sql";
import "prismjs/components/prism-bash";
import "prismjs/components/prism-yaml";
import "prismjs/components/prism-markdown";
import "prismjs/components/prism-diff";
import "prismjs/themes/prism.css";
import "prismjs/plugins/line-numbers/prism-line-numbers";
import "prismjs/plugins/line-numbers/prism-line-numbers.css";
import "./App.css";
import Review from "./Review";
import type * as main from "../bindings/github.com/yangjh-xbmu/md-preview/models";
import FrontmatterTable from "./FrontmatterTable";
import { isFullscreenShortcut, isQuitShortcut } from "./keyboard";
import { renderMermaidBlocks, reinitForTheme } from "./mermaid";

type PreviewPayload = {
	filePath: string;
	sequence: number;
	html: string;
	version: string;
	renderedAt: string;
	error?: string;
	review?: main.ReviewStatus | null;
	frontmatter?: Record<string, unknown> | null;
};

type TocItem = {
	id: string;
	text: string;
	level: number;
};

type ThemeName = "github-light" | "github-dark" | "github-sepia";

type CodeBlockLanguage = string;

type UpdateStatus = {
	state: string;
	currentVersion: string;
	latestVersion: string;
	message: string;
	downloadedPath: string;
	releaseURL: string;
	checkedAt: string;
};

const fallbackMarkup = "<p>No Markdown file is loaded. Open a file or pass one on the command line.</p>";

const statusUnknown = "Loading preview...";
const themeStorageKey = "md-preview.theme";
const backendLoadTimeoutMs = 3000;

function isExternalHref(href: string): boolean {
	const normalized = href.trim().toLowerCase();
	return normalized.startsWith("http://") || normalized.startsWith("https://") || normalized.startsWith("mailto:");
}

const themeLabels: Record<ThemeName, string> = {
	"github-light": "Light",
	"github-dark": "Dark",
	"github-sepia": "Sepia",
};

const initialUpdateStatus: UpdateStatus = {
	state: "idle",
	currentVersion: "",
	latestVersion: "",
	message: "Automatic updates are enabled.",
	downloadedPath: "",
	releaseURL: "",
	checkedAt: "",
};

function slugifyHeading(text: string, fallbackIndex: number): string {
	const base = text
		.trim()
		.toLowerCase()
		.replace(/[^\w\u4e00-\u9fa5]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.replace(/-+/g, "-");

	if (!base) {
		return `heading-${fallbackIndex}`;
	}
	return base;
}

function extractTocAndNormalizeHtml(rawHtml: string): { html: string; toc: TocItem[] } {
	if (!rawHtml) {
		return { html: fallbackMarkup, toc: [] };
	}

	const parser = new DOMParser();
	const doc = parser.parseFromString(rawHtml, "text/html");
	const used = new Map<string, number>();
	const headings = Array.from(doc.querySelectorAll("h1, h2, h3, h4, h5, h6"));
	const toc: TocItem[] = [];

	headings.forEach((heading, index) => {
		const idSource = heading.getAttribute("id") || heading.textContent || "";
		let id = heading.getAttribute("id");
		if (!id || !id.trim()) {
			id = slugifyHeading(idSource, index);
		}

		const unique = `${id}-${(used.get(id) || 0) + 1}`;
		const finalId = used.get(id) ? unique : id;
		used.set(id, (used.get(id) || 0) + 1);
		heading.setAttribute("id", finalId);

		const text = heading.textContent?.trim() || "";
		const level = Number(heading.tagName.substring(1));

		if (text) {
			toc.push({
				id: finalId,
				text,
				level,
			});
		}
	});

	return {
		html: doc.body ? doc.body.innerHTML : rawHtml,
		toc,
	};
}

function readCodeLanguage(codeBlock: HTMLElement): CodeBlockLanguage | null {
	const className = codeBlock.getAttribute("class") || "";
	const match = className.match(/language-([\w-]+)/i);
	if (!match) {
		return null;
	}
	return match[1].toLowerCase();
}

function getLanguageLabel(codeBlock: HTMLElement): string {
	const language = readCodeLanguage(codeBlock);
	return language ? language.toUpperCase() : "";
}

function App() {
	const [payload, setPayload] = useState<PreviewPayload>({
		filePath: "",
		sequence: 0,
		html: "",
		version: "",
		renderedAt: "",
	});
	const [contentHtml, setContentHtml] = useState(fallbackMarkup);
	const [frontmatterData, setFrontmatterData] = useState<Record<string, unknown> | null>(null);
	const [busy, setBusy] = useState(true);
	const [theme, setTheme] = useState<ThemeName>(() => {
		const saved = window.localStorage.getItem(themeStorageKey) as ThemeName | null;
		return saved === "github-dark" || saved === "github-sepia" || saved === "github-light" ? saved : "github-light";
	});
	const [toc, setToc] = useState<TocItem[]>([]);
	const [tocVisible, setTocVisible] = useState(true);
	const [fullscreen, setFullscreen] = useState(false);
	const [actionMessage, setActionMessage] = useState("");
	const [autoUpdateEnabled, setAutoUpdateEnabledState] = useState(true);
	const [updateStatus, setUpdateStatus] = useState<UpdateStatus>(initialUpdateStatus);
	const [menuOpen, setMenuOpen] = useState(false);
	const navHistory = useRef<string[]>([]);
	const navIndex = useRef(-1);
	const previewRef = useRef<HTMLDivElement | null>(null);
	const menuRef = useRef<HTMLDivElement | null>(null);

	const lastSequence = useRef(0);
	const pendingHistory = useRef<{ path: string; index: number } | null>(null);
	const applyPayload = (next: PreviewPayload) => {
		if (next.sequence <= lastSequence.current) return false;
		lastSequence.current = next.sequence;
		setBusy(false);
		setPayload(next);
		// Only the active file can publish a sequenced event, even a read error.
		// A failed SetFile has sequence zero and is rejected above.
		const pending = pendingHistory.current;
		if (pending && pending.path === next.filePath && navHistory.current[pending.index] === pending.path) {
			navIndex.current = pending.index;
			pendingHistory.current = null;
			setActionMessage("");
		}
		if (next.error) return false;

		const normalized = extractTocAndNormalizeHtml(next.html || "");
		setContentHtml(normalized.html);
		setToc(normalized.toc);
		setFrontmatterData(typeof next.frontmatter === "object" && next.frontmatter !== null ? next.frontmatter as Record<string, unknown> : null);

		if (next.filePath) {
			const hist = navHistory.current;
			const idx = navIndex.current;
			if (idx >= 0 && idx < hist.length && hist[idx] === next.filePath) {
				return true;
			}
			hist.splice(idx + 1);
			hist.push(next.filePath);
			navIndex.current = hist.length - 1;
		}
		return true;
	};

	useEffect(() => {
		let mounted = true;

		const showLoadError = (message: string) => {
			if (mounted && !lastSequence.current) {
				setBusy(false);
				setPayload(current => ({ ...current, error: message }));
			}
		};
		const timeout = window.setTimeout(() => {
			showLoadError("Backend did not respond. Use Open File or restart the app with a Markdown path.");
		}, backendLoadTimeoutMs);
		const loadInitial = async () => {
			try {
				const next = await LoadMarkdown();
				if (mounted) applyPayload(next);
			} catch (error) {
				showLoadError(error instanceof Error ? error.message : "Failed to load Markdown preview.");
			} finally {
				window.clearTimeout(timeout);
			}
		};

		const handleUpdate = (next: PreviewPayload) => {
			if (mounted) {
				applyPayload(next);
			}
		};
		const handleThemeChange = (nextTheme: ThemeName) => {
			if (mounted) {
				setTheme(nextTheme);
			}
		};
		const handleStatusMessage = (message: string) => {
			if (mounted) {
				setActionMessage(message);
			}
		};
		const handleUpdateStatus = (nextStatus: UpdateStatus) => {
			if (mounted) {
				setUpdateStatus(nextStatus);
			}
		};
		const syncFullscreenState = async () => {
			try {
				const isFullscreen = await Window.IsFullscreen();
				if (mounted) {
					setFullscreen(isFullscreen);
				}
			} catch {
				if (mounted) {
					setFullscreen(false);
				}
			}
		};

		loadInitial();
		void (async () => {
			try {
				const [settings, status] = await Promise.all([GetUpdateSettings(), GetUpdateStatus()]);
				if (mounted) {
					setAutoUpdateEnabledState(settings.autoUpdateEnabled);
					setUpdateStatus(status);
				}
			} catch {
				if (mounted) {
					setUpdateStatus({
						...initialUpdateStatus,
						state: "failed",
						message: "Failed to load update settings.",
					});
				}
			}
		})();
		void syncFullscreenState();
		Events.On("markdown-updated", event => handleUpdate(event.data));
		Events.On("theme-changed", event => handleThemeChange(event.data));
		Events.On("status-message", event => handleStatusMessage(event.data));
		Events.On("update-status-changed", event => handleUpdateStatus(event.data));

		return () => {
			mounted = false;
			window.clearTimeout(timeout);
			Events.Off("markdown-updated");
			Events.Off("theme-changed");
			Events.Off("status-message");
			Events.Off("update-status-changed");
		};
	}, []);

	useEffect(() => {
		const onDrop = (paths: string[]) => {
			const first = paths && paths[0] ? paths[0].trim() : "";
			if (!first) {
				return;
			}
			void loadFromPath(first);
		};

		return Events.On("files-dropped", event => onDrop(event.data));
	}, []);

	useEffect(() => {
		document.documentElement.setAttribute("data-theme", theme);
		window.localStorage.setItem(themeStorageKey, theme);
		void SetTheme(theme);
	}, [theme]);

	useEffect(() => {
		const onExternalLinkClick = (event: MouseEvent) => {
			const target = event.target as Element | null;
			const anchor = target?.closest("a") as HTMLAnchorElement | null;
			if (!anchor) {
				return;
			}

			const href = anchor.getAttribute("href") || "";
			if (!isExternalHref(href)) {
				return;
			}

			event.preventDefault();
			Browser.OpenURL(href);
		};

		document.addEventListener("click", onExternalLinkClick, true);
		return () => document.removeEventListener("click", onExternalLinkClick, true);
	}, []);

	useEffect(() => {
		const onDocumentPointerDown = (event: PointerEvent) => {
			if (!menuRef.current || menuRef.current.contains(event.target as Node)) {
				return;
			}
			setMenuOpen(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (document.querySelector(".review-shell[data-reviewing=true], .review-shell dialog[open]")) {
				if ((event.ctrlKey || event.metaKey) && ["p", "s", "o"].includes(event.key.toLowerCase())) event.preventDefault();
				return;
			}
			if (event.key === "Escape") {
				setMenuOpen(false);
				return;
			}

			if (isFullscreenShortcut(event)) {
				event.preventDefault();
				void toggleFullscreen();
				return;
			}
			if (event.altKey && event.key === "ArrowLeft") {
				event.preventDefault();
				void navigateHistory(-1);
				return;
			}
			if (event.altKey && event.key === "ArrowRight") {
				event.preventDefault();
				void navigateHistory(1);
				return;
			}

			if (!event.ctrlKey && !event.metaKey) {
				return;
			}
			if (isQuitShortcut(event)) {
				event.preventDefault();
				Application.Quit();
				return;
			}

			const key = event.key.toLowerCase();
			if (key === "c") {
				const text = window.getSelection()?.toString() ?? "";
				if (text.trim()) {
					event.preventDefault();
					void Clipboard.SetText(text);
				}
				return;
			}
			if (key === "a") {
				event.preventDefault();
				const selection = document.getSelection();
				if (selection && previewRef.current) {
					selection.selectAllChildren(previewRef.current);
				}
				return;
			}
			if (key === "o") {
				event.preventDefault();
				void openMarkdownFile();
			}
			if (key === "s") {
				event.preventDefault();
				void exportHtml();
			}
			if (key === "p") {
				event.preventDefault();
				printToPdf();
			}
			if (key === "t") {
				event.preventDefault();
				toggleToc();
			}
		};

		document.addEventListener("pointerdown", onDocumentPointerDown);
		window.addEventListener("keydown", onKeyDown);

		return () => {
			document.removeEventListener("pointerdown", onDocumentPointerDown);
			window.removeEventListener("keydown", onKeyDown);
		};
	});

	useEffect(() => {
		const root = previewRef.current;
		if (!root) {
			return;
		}

		reinitForTheme(theme);
		void renderMermaidBlocks(root, theme);
	}, [contentHtml, theme, payload.review?.epoch]);

	useEffect(() => {
		const root = previewRef.current;
		if (!root) {
			return;
		}

		const blocks = Array.from(root.querySelectorAll("pre > code")).map((node) => node as HTMLElement);
		blocks.forEach((codeBlock) => {
			if (codeBlock.classList.contains("language-mermaid")) {
				return;
			}
			const pre = codeBlock.parentElement;
			if (!pre) {
				return;
			}

			pre.classList.add("line-numbers", "md-code-block");
			if (!pre.querySelector(".md-code-copy")) {
				const copyButton = document.createElement("button");
				const language = getLanguageLabel(codeBlock);
				copyButton.type = "button";
				copyButton.className = "md-code-copy";
				copyButton.textContent = language ? `${language} Copy` : "Copy";
				pre.appendChild(copyButton);

				copyButton.addEventListener("click", async () => {
					try {
						await navigator.clipboard.writeText(codeBlock.textContent || "");
						copyButton.textContent = "Copied";
						window.setTimeout(() => {
							copyButton.textContent = language ? `${language} Copy` : "Copy";
						}, 1200);
					} catch {
						copyButton.textContent = "Failed";
						window.setTimeout(() => {
							copyButton.textContent = language ? `${language} Copy` : "Copy";
						}, 1200);
					}
				});
			}
		});

		Prism.highlightAllUnder(root);
	}, [contentHtml, payload.review?.epoch]);

	useEffect(() => {
		const previewEl = previewRef.current;
		if (!previewEl) return;

		const handleMouseUp = (event: MouseEvent) => {
			if (event.button !== 0) return;
			if ((event.target as HTMLElement).closest(".md-code-copy")) return;

			const text = window.getSelection()?.toString() ?? "";
			if (!text.trim()) return;

			void Clipboard.SetText(text);
		};

		previewEl.addEventListener("mouseup", handleMouseUp);
		return () => previewEl.removeEventListener("mouseup", handleMouseUp);
	}, [payload.review?.epoch]);

	useEffect(() => {
			const previewEl = previewRef.current;
			if (!previewEl) return;

			const handleClick = (event: MouseEvent) => {
				const anchor = (event.target as HTMLElement).closest("a") as HTMLAnchorElement | null;
				if (!anchor) return;

				const href = anchor.getAttribute("href") || "";
				if (!href || href.startsWith("#") || isExternalHref(href)) return;

				event.preventDefault();

				void (async () => {
					try {
						const resolved = await ResolveWikiLink(href);
						if (!resolved) {
							setActionMessage(`Wiki link target not found: ${href}`);
							return;
						}
						const next = await SetFile(resolved);
						applyPayload(next);
						setActionMessage(next.error ? next.error : `Navigated to ${resolved}  (Alt+← back, Alt+→ forward)`);
					} catch {
						setActionMessage(`Failed to resolve wiki link: ${href}`);
					}
				})();
			};

			previewEl.addEventListener("click", handleClick);
			return () => previewEl.removeEventListener("click", handleClick);
		}, [contentHtml, payload.review?.epoch]);

	const onTocNavigation = (event: MouseEvent, id: string) => {
		event.preventDefault();
		const target = document.getElementById(id);
		if (target) {
			target.scrollIntoView({ behavior: "smooth", block: "start" });
		}
	};


	const navigateHistory = async (step: -1 | 1) => {
		const index = navIndex.current + step;
		const path = navHistory.current[index];
		const direction = step < 0 ? "back" : "forward";
		if (!path) {
			setActionMessage(step < 0 ? "No previous page." : "No next page.");
			return;
		}
		const pending = { path, index };
		pendingHistory.current = pending;
		try {
			const next = await SetFile(path);
			if (next.error) {
				setActionMessage(next.error);
				return;
			}
			if (applyPayload(next)) {
				setActionMessage(`Navigated ${direction}  (Alt+← back, Alt+→ forward)`);
			}
		} catch {
			setActionMessage(`Failed to navigate ${direction}.`);
		} finally {
			if (pendingHistory.current === pending) pendingHistory.current = null;
		}
	};

	const loadFromPath = async (pathValue: string) => {
		const trimmed = pathValue.trim();
		if (!trimmed) {
			setActionMessage("Please enter a Markdown file path.");
			return;
		}

		try {
			const next = await SetFile(trimmed);
			applyPayload(next);
			setActionMessage(next.error ? next.error : "File loaded.");
		} catch {
			setActionMessage("Failed to load file path. Check the path and permissions.");
		}
	};

	const openMarkdownFile = async () => {
		setMenuOpen(false);
		try {
			const next = await OpenMarkdownFile();
			applyPayload(next);
			setActionMessage(next.error ? next.error : "File loaded.");
		} catch {
			setActionMessage("Failed to open Markdown file.");
		}
	};

	const exportHtml = async () => {
		setMenuOpen(false);
		try {
			const saved = await ExportHTMLWithDialog();
			if (saved) {
				setActionMessage(`Exported HTML to: ${saved}`);
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : "Export failed.";
			setActionMessage(message);
		}
	};

	const printToPdf = () => {
		setMenuOpen(false);
		document.documentElement.classList.add("printing");
		PrintPreview();
		document.documentElement.classList.remove("printing");
		setActionMessage("Print dialog opened.");
	};

	const toggleToc = () => {
		setMenuOpen(false);
		setTocVisible((current) => {
			const next = !current;
			setActionMessage(next ? "Table of Contents shown." : "Table of Contents hidden.");
			return next;
		});
	};

	const toggleFullscreen = async () => {
		setMenuOpen(false);
		try {
			const isFullscreen = await Window.IsFullscreen();
			if (isFullscreen) {
				Window.UnFullscreen();
				setFullscreen(false);
				setActionMessage("Exited full screen.");
				return;
			}

			Window.Fullscreen();
			setFullscreen(true);
			setActionMessage("Entered full screen.");
		} catch {
			setActionMessage("Failed to toggle full screen.");
		}
	};

	const selectTheme = (nextTheme: ThemeName) => {
		setMenuOpen(false);
		setTheme(nextTheme);
	};

	const toggleAutoUpdate = async () => {
		try {
			const next = await SetAutoUpdateEnabled(!autoUpdateEnabled);
			setAutoUpdateEnabledState(next.autoUpdateEnabled);
			const status = await GetUpdateStatus();
			setUpdateStatus(status);
			setActionMessage(status.message);
		} catch {
			setActionMessage("Failed to update automatic update setting.");
		}
	};

	const checkForUpdates = async () => {
		try {
			const status = await CheckForUpdates(true);
			setUpdateStatus(status);
			setActionMessage(status.message);
		} catch {
			setActionMessage("Failed to check for updates.");
		}
	};

	const installStagedUpdate = async () => {
		try {
			const status = await InstallStagedUpdate();
			setUpdateStatus(status);
			setActionMessage(status.message);
		} catch {
			setActionMessage("Failed to install staged update.");
		}
	};

	const showToc = toc.length > 0 && tocVisible;
	const paper = (
		<>
			<FrontmatterTable frontmatter={frontmatterData} />
			<div ref={previewRef} className={`markdown-body theme-${theme}`} dangerouslySetInnerHTML={{ __html: contentHtml }} />
		</>
	);

	return (
		<div className={`min-h-screen transition-colors duration-200 md-preview-root theme-shell-${theme}`}>
			<div ref={menuRef} className="md-floating-menu">
				<button
					type="button"
					className="md-menu-trigger"
					aria-haspopup="menu"
					aria-expanded={menuOpen}
					onClick={() => setMenuOpen((current) => !current)}
				>
					Menu
				</button>

				{menuOpen ? (
					<div className="md-menu-popover" role="menu">
						<div className="md-menu-section">
							<p className="md-menu-label">File</p>
							<button type="button" role="menuitem" className="md-menu-item" onClick={openMarkdownFile}>
								<span>Open Markdown</span>
								<kbd>Ctrl O</kbd>
							</button>
							<button type="button" role="menuitem" className="md-menu-item" onClick={exportHtml}>
								<span>Export HTML</span>
								<kbd>Ctrl S</kbd>
							</button>
							<button type="button" role="menuitem" className="md-menu-item" onClick={printToPdf}>
								<span>Print / PDF</span>
								<kbd>Ctrl P</kbd>
							</button>
						</div>

						<div className="md-menu-section">
							<p className="md-menu-label">View</p>
							<button type="button" role="menuitem" className="md-menu-item" onClick={toggleToc}>
								<span>{tocVisible ? "Hide TOC" : "Show TOC"}</span>
								<kbd>Ctrl T</kbd>
							</button>
							<button type="button" role="menuitem" className="md-menu-item" onClick={toggleFullscreen}>
								<span>{fullscreen ? "Exit Full Screen" : "Full Screen"}</span>
								<kbd>F11 / ⌥F11</kbd>
							</button>
								<button type="button" role="menuitem" className="md-menu-item" onClick={() => { setMenuOpen(false); void navigateHistory(-1); }}>
									<span>Back</span>
									<kbd>Alt ←</kbd>
								</button>
								<button type="button" role="menuitem" className="md-menu-item" onClick={() => { setMenuOpen(false); void navigateHistory(1); }}>
									<span>Forward</span>
									<kbd>Alt →</kbd>
								</button>
						</div>

						<div className="md-menu-section">
							<p className="md-menu-label">Theme</p>
							<div className="md-theme-grid">
								{(["github-light", "github-dark", "github-sepia"] as ThemeName[]).map((item) => (
									<button
										key={item}
										type="button"
										role="menuitemradio"
										aria-checked={theme === item}
										className={`md-theme-choice ${theme === item ? "is-active" : ""}`}
										onClick={() => selectTheme(item)}
									>
										<span className={`md-theme-swatch ${item}`} />
										<span>{themeLabels[item]}</span>
									</button>
								))}
							</div>
						</div>

						<div className="md-menu-section">
							<p className="md-menu-label">Updates</p>
							<button
								type="button"
								role="menuitemcheckbox"
								aria-checked={autoUpdateEnabled}
								className="md-menu-item"
								onClick={toggleAutoUpdate}
							>
								<span>Auto Updates</span>
								<span className={`md-update-pill ${autoUpdateEnabled ? "is-on" : "is-off"}`}>
									{autoUpdateEnabled ? "On" : "Off"}
								</span>
							</button>
							<button type="button" role="menuitem" className="md-menu-item" onClick={checkForUpdates}>
								<span>Check Updates</span>
								<span className="md-update-pill">{updateStatus.state === "checking" ? "..." : "Now"}</span>
							</button>
							{updateStatus.state === "ready" ? (
								<button type="button" role="menuitem" className="md-menu-item" onClick={installStagedUpdate}>
									<span>Restart to Install</span>
									<span className="md-update-pill is-on">Ready</span>
								</button>
							) : null}
							<div className={`md-update-status is-${updateStatus.state}`}>
								{updateStatus.message || "Automatic updates are enabled."}
							</div>
						</div>
					</div>
				) : null}
			</div>

			<div className="mx-auto flex max-w-[1400px] flex-col gap-3 p-4">
				{!payload.review?.epoch && (busy || actionMessage) ? (
					<div className="md-preview-status md-preview-subtle">
						{busy ? statusUnknown : actionMessage}
					</div>
				) : null}

				{payload.error || payload.review?.error ? (
					<div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
						{payload.error || `Review baseline unavailable: ${payload.review?.error}`}
					</div>
				) : null}

				{payload.review?.epoch ? (
					<Review key={payload.review.epoch} status={payload.review} theme={theme}
						message={busy ? statusUnknown : actionMessage} filePath={payload.filePath} version={payload.version} onPayload={applyPayload}
						tocVisible={tocVisible} toggleToc={toggleToc}>
						{paper}
					</Review>
				) : (
					<div className={`md-preview-content-layout ${showToc ? "" : "is-single-column"}`}>
						<section className="md-preview-panel md-preview-main-panel">
							{paper}
						</section>

						{showToc ? (
							<aside className="md-preview-toc md-preview-panel">
								<h2 className="mb-3 text-sm font-semibold">Table of Contents</h2>
								<nav aria-label="Table of contents">
									<ul className="space-y-1">
										{toc.map((item) => (
											<li key={item.id} style={{ paddingLeft: `${Math.max(item.level - 1, 0) * 0.75}rem` }}>
												<a href={`#${item.id}`} onClick={(event) => onTocNavigation(event.nativeEvent, item.id)} className="md-preview-subtle text-sm">
													{item.text}
												</a>
											</li>
										))}
									</ul>
								</nav>
							</aside>
						) : null}
					</div>
				)}
			</div>
		</div>
	);
}

export default App;
