// INPUT: Wails runtime bindings, rendered Markdown payloads, preview interactions, and theme state.
// OUTPUT: Desktop Markdown preview UI with safe external-link routing and document navigation.
// POS: Main React application shell for the md-preview Wails frontend.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Application, Browser, Clipboard, Events, Window } from "/wails/runtime.js";
import {
	CheckForUpdates,
	DeferUpdate,
	GetUpdateResume,
	SetInstallOnExit,
	SetAutomaticInstallation,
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
import { addColorSwatches } from "./colorSwatches";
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
import { useNativeMenu } from "./nativeMenu";
import Review from "./Review";
import UpdateDialog, { type Resume } from "./UpdateDialog";
import type * as main from "../bindings/github.com/yangjh-xbmu/md-preview/models";
import FrontmatterTable from "./FrontmatterTable";
import { getTabCycleStep, isFullscreenShortcut, isQuitShortcut } from "./keyboard";
import { renderMermaidBlocks, reinitForTheme } from "./mermaid";
import { clearSession, loadSession, saveSession, type TabSession } from "./session";
import { rememberClosed, takeClosed, type ClosedTab } from "./closedTabs";
import {
	activateTab,
	closeTab,
	cycleTabId,
	fileBaseName,
	getActiveTab,
	initialTabsState,
	isEmptyConfigError,
	navigateActiveTab,
	openTab,
	saveActiveScroll,
	tabDisplayLabels,
	type TabsState,
} from "./tabs";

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

type UpdateStatus = main.UpdateStatus;

const fallbackMarkup = "<p>No Markdown file is loaded. Open a file or pass one on the command line.</p>";

const statusUnknown = "Loading preview...";
const themeStorageKey = "md-preview.theme";
const backendLoadTimeoutMs = 3000;
const maxClosedTabs = 10;

function isExternalHref(href: string): boolean {
	const normalized = href.trim().toLowerCase();
	return normalized.startsWith("http://") || normalized.startsWith("https://") || normalized.startsWith("mailto:");
}

const initialUpdateStatus: UpdateStatus = {
	sequence: 0,
	state: "idle",
	notes: "",
	progress: 0,
	currentVersion: "",
	latestVersion: "",
	message: "等待检查更新",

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

const tabFileIcon = (
	<svg className="md-tab-file-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
		<path d="M4 1.75h5.2L12 4.55v9.7H4z" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
		<path d="M9 1.9v2.9h2.8" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
	</svg>
);

const plusIcon = (
	<svg className="md-tab-action-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
		<path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
	</svg>
);

const chevronDownIcon = (
	<svg className="md-tab-action-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
		<path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
	</svg>
);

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
	const [switching, setSwitching] = useState(false);
	const [theme, setTheme] = useState<ThemeName>(() => {
		try {
			const saved = window.localStorage.getItem(themeStorageKey) as ThemeName | null;
			return saved === "github-dark" || saved === "github-sepia" || saved === "github-light" ? saved : "github-light";
		} catch {
			return "github-light";
		}
	});
	const [toc, setToc] = useState<TocItem[]>([]);
	const [tocVisible, setTocVisible] = useState(true);
	const [actionMessage, setActionMessage] = useState("");
	const [switchError, setSwitchError] = useState("");
	const [tabsState, setTabsState] = useState<TabsState>(initialTabsState);
	const [closedTabs, setClosedTabs] = useState<ClosedTab[]>([]);
	const [dialogOpen, setDialogOpen] = useState(false);
	const [activeTabRevealSeq, setActiveTabRevealSeq] = useState(0);
	const [pathInputOpen, setPathInputOpen] = useState(false);
	const [pathDraft, setPathDraft] = useState("");
	const [tabMenuOpen, setTabMenuOpen] = useState(false);
	const [settings, setSettings] = useState({autoUpdateEnabled: true, installOnExit: true});
	const [showUpdate, setShowUpdate] = useState(false);
	const [resume, setResume] = useState<Resume>();
	const reviewPosition = useRef<Resume>();
	const restored = useRef(false);
	const [updateStatus, setUpdateStatus] = useState<UpdateStatus>(initialUpdateStatus);
	const [reviewMode, setReviewMode] = useState("阅读");
	const tabsStateRef = useRef<TabsState>(initialTabsState);
	const closedTabsRef = useRef<ClosedTab[]>([]);
	const readingRef = useRef(true);
	const rootRef = useRef<HTMLDivElement | null>(null);
	const tabBarShellRef = useRef<HTMLDivElement | null>(null);
	const previewRef = useRef<HTMLDivElement | null>(null);
	const tabListRef = useRef<HTMLDivElement | null>(null);
	const tabMenuButtonRef = useRef<HTMLButtonElement | null>(null);
	const pathInputRef = useRef<HTMLInputElement | null>(null);
	const lastSequence = useRef(0);
	const initialLoadPendingRef = useRef(true);
	const restorePendingRef = useRef(false);
	const documentReceivedRef = useRef(false);
	const userFileActionRef = useRef(false);
	const opQueue = useRef<Promise<void>>(Promise.resolve());
	const switchingCountRef = useRef(0);
	const loadedRef = useRef(false);
	const inFlightSwitchRef = useRef(0);
	const inFlightDialogRef = useRef(0);
	const bufferedEvents = useRef<PreviewPayload[]>([]);
	const pendingScrollRestore = useRef<number | null>(null);

	const commitTabs = (next: TabsState) => {
		tabsStateRef.current = next;
		setTabsState(next);
	};

	const commitClosedTabs = (next: ClosedTab[]) => {
		closedTabsRef.current = next;
		setClosedTabs(next);
	};

	const forgetClosed = (filePath: string) => {
		if (!filePath || closedTabsRef.current.length === 0) return;
		const { entry, remaining } = takeClosed(closedTabsRef.current, filePath);
		if (entry) commitClosedTabs(remaining);
	};

	const persistSession = (state: TabsState) => {
		const active = getActiveTab(state);
		if (!active) {
			clearSession();
			return;
		}
		saveSession(
			state.tabs.map((tab) => tab.filePath),
			active.filePath,
		);
	};

	const isReviewLocked = () =>
		!readingRef.current || !!document.querySelector(".review-shell[data-reviewing=true]");

	const isInteractionLocked = () =>
		isReviewLocked() || !!document.querySelector("dialog[open]");

	const enqueueFileOp = (fn: () => Promise<void>) => {
		switchingCountRef.current++;
		if (switchingCountRef.current === 1) setSwitching(true);
		const execute = async () => {
			try {
				await fn();
			} finally {
				switchingCountRef.current--;
				if (switchingCountRef.current === 0) setSwitching(false);
			}
		};
		const run = opQueue.current.then(execute, execute);
		opQueue.current = run;
		return run;
	};

	const applyRenderState = (next: PreviewPayload) => {
		setPayload(next);
		if (next.error) return false;
		const normalized = extractTocAndNormalizeHtml(next.html || "");
		setContentHtml(normalized.html);
		setToc(normalized.toc);
		setFrontmatterData(
			typeof next.frontmatter === "object" && next.frontmatter !== null
				? (next.frontmatter as Record<string, unknown>)
				: null,
		);
		return true;
	};

	const applyPayload = (next: PreviewPayload) => {
		if (!next) return false;
		if (isEmptyConfigError(next.filePath, next.error)) {
			if (initialLoadPendingRef.current || restorePendingRef.current) {
				return false;
			}
			if (next.sequence <= lastSequence.current) return false;
			lastSequence.current = next.sequence;
			if (tabsStateRef.current.tabs.length === 0) {
				setBusy(false);
				if (!userFileActionRef.current) {
					setSwitchError("");
					setPayload({ ...next, error: undefined });
				}
			}
			return false;
		}
		if (next.sequence <= lastSequence.current) return false;
		let active = getActiveTab(tabsStateRef.current);
		if (!active && next.filePath) {
			const opened = openTab(tabsStateRef.current, next.filePath);
			commitTabs(opened.state);
			if (!next.error) {
				persistSession(opened.state);
				forgetClosed(next.filePath);
			}
			active = opened.tab;
		}
		if (active && next.filePath && next.filePath !== active.filePath) {
			return false;
		}
		if (next.filePath) documentReceivedRef.current = true;
		lastSequence.current = next.sequence;
		setBusy(false);
		setSwitchError("");
		return applyRenderState(next);
	};

	const flushBufferedEvents = (confirmedPath: string) => {
		if (!bufferedEvents.current.length) return;
		const pending = bufferedEvents.current;
		bufferedEvents.current = [];
		for (const ev of pending) {
			if (!ev || !confirmedPath || ev.filePath !== confirmedPath) continue;
			applyPayload(ev);
		}
	};

	const scheduleScrollRestore = (targetScrollY: number | null) => {
		if (targetScrollY === null) return;
		pendingScrollRestore.current = targetScrollY;
	};

	const currentLeavingScrollY = () =>
		pendingScrollRestore.current === null ? window.scrollY : undefined;

	const runSwitch = async (
		mode: "open" | "activate" | "close-activate" | "wiki" | "history",
		call: () => Promise<PreviewPayload>,
		options: {
			buffer?: "all" | "other";
			targetTabId?: string;
			closingTabId?: string;
			targetHistoryIndex?: number;
			restoreScrollY?: number;
			silentCancel?: boolean;
			silentSameFile?: boolean;
			suppressError?: boolean;
		} = {},
	): Promise<{ ok: boolean; payload: PreviewPayload | null; created?: boolean; error?: string }> => {
		const bufferMode = options.buffer ?? "all";
		const prevState = tabsStateRef.current;
		const prevActive = getActiveTab(prevState);
		const prevPath = prevActive?.filePath ?? "";
		const leavingScrollY = currentLeavingScrollY();

		if (bufferMode === "all") inFlightSwitchRef.current++;
		else inFlightDialogRef.current++;

		let next: PreviewPayload;
		try {
			next = await call();
		} catch (error) {
			const message = error instanceof Error ? error.message : "Failed to load Markdown file.";
			userFileActionRef.current = true;
			if (bufferMode === "all") inFlightSwitchRef.current--;
			else inFlightDialogRef.current--;
			flushBufferedEvents(prevPath);
			if (!options.suppressError) setSwitchError(message);
			return { ok: false, payload: null, error: message };
		}

		if (bufferMode === "all") inFlightSwitchRef.current--;
		else inFlightDialogRef.current--;

		if (isReviewLocked()) {
			flushBufferedEvents(prevPath);
			return { ok: false, payload: next ?? null };
		}

		if (!next || (next.sequence === 0 && !next.error && !next.filePath)) {
			flushBufferedEvents(prevPath);
			return { ok: false, payload: next ?? null };
		}
		if (next.sequence === 0 || (next.error && next.filePath !== prevPath) || !next.filePath) {
			const message = next.error || "Failed to load Markdown file.";
			userFileActionRef.current = true;
			flushBufferedEvents(prevPath);
			if (!options.suppressError) setSwitchError(message);
			return { ok: false, payload: next, error: message };
		}
		if (next.error && next.filePath === prevPath) {
			userFileActionRef.current = true;
			setSwitchError("");
			if (next.sequence > lastSequence.current) {
				lastSequence.current = next.sequence;
				setBusy(false);
				setPayload(next);
			}
			flushBufferedEvents(prevPath);
			return { ok: false, payload: next, error: next.error };
		}

		let created = false;
		let targetScrollY: number | null = null;
		const sameFileRefresh = next.filePath === prevPath && mode === "open";

		if (sameFileRefresh) {
			setActiveTabRevealSeq((seq) => seq + 1);
		} else {
			const beforeState = tabsStateRef.current;
			let updatedState = beforeState;
			if (mode === "open") {
				const result = openTab(updatedState, next.filePath, leavingScrollY);
				updatedState = result.state;
				created = result.created;
				targetScrollY = created ? (options.restoreScrollY ?? 0) : result.tab.scrollY;
				if (created && options.restoreScrollY !== undefined) {
					updatedState = saveActiveScroll(updatedState, targetScrollY);
					targetScrollY = getActiveTab(updatedState)?.scrollY ?? 0;
				}
			} else if (mode === "activate" && options.targetTabId) {
				const result = activateTab(updatedState, options.targetTabId, leavingScrollY);
				updatedState = result.state;
				targetScrollY = result.tab?.scrollY ?? 0;
			} else if (mode === "close-activate" && options.closingTabId) {
				const result = closeTab(updatedState, options.closingTabId);
				updatedState = result.state;
				if (options.targetTabId && updatedState.tabs.some((tab) => tab.id === options.targetTabId)) {
					const activated = activateTab(updatedState, options.targetTabId);
					updatedState = activated.state;
					targetScrollY = activated.tab?.scrollY ?? 0;
				} else {
					targetScrollY = result.nextActiveTab?.scrollY ?? 0;
				}
			} else if (mode === "wiki") {
				updatedState = navigateActiveTab(updatedState, next.filePath, undefined, leavingScrollY);
				targetScrollY = getActiveTab(updatedState)?.scrollY ?? 0;
			} else if (mode === "history") {
				updatedState = navigateActiveTab(updatedState, next.filePath, options.targetHistoryIndex, leavingScrollY);
				const nextActive = getActiveTab(updatedState);
				targetScrollY = nextActive?.scrollY ?? 0;
			}
			const sessionChanged =
				updatedState.activeId !== beforeState.activeId ||
				updatedState.tabs.length !== beforeState.tabs.length ||
				updatedState.tabs.some((tab, index) => tab.filePath !== beforeState.tabs[index]?.filePath);
			commitTabs(updatedState);
			if (sessionChanged) persistSession(updatedState);
		}

		if (!sameFileRefresh) {
			scheduleScrollRestore(targetScrollY);
		}
		forgetClosed(next.filePath);
		userFileActionRef.current = true;
		documentReceivedRef.current = true;
		if (next.sequence > lastSequence.current) {
			lastSequence.current = next.sequence;
			setBusy(false);
			setSwitchError("");
			applyRenderState(next);
		} else {
			setBusy(false);
			setSwitchError("");
		}

		flushBufferedEvents(next.filePath);
		return { ok: true, payload: next, created };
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
		const restoreSession = async (session: TabSession, emptyPayload: PreviewPayload) => {
			const activeIndex = session.paths.indexOf(session.activePath);
			const probeOrder = session.paths
				.map((_, index) => index)
				.filter((index) => index !== activeIndex);
			if (activeIndex !== -1) probeOrder.push(activeIndex);

			inFlightSwitchRef.current++;
			let inFlightActive = true;
			const releaseInFlight = () => {
				if (!inFlightActive) return;
				inFlightActive = false;
				inFlightSwitchRef.current--;
			};

			try {
				const results = new Map<number, { rawPath: string; payload: PreviewPayload }>();
				let lastBackendPath = "";
				for (const index of probeOrder) {
					if (!mounted || isReviewLocked()) return;
					const rawPath = session.paths[index];
					let res: PreviewPayload | null = null;
					try {
						res = await SetFile(rawPath);
					} catch {
						res = null;
					}
					if (!mounted || isReviewLocked()) return;
					if (res && res.sequence > 0 && !res.error && res.filePath) {
						lastBackendPath = res.filePath;
						results.set(index, { rawPath, payload: res });
					}
				}

				type RestoredTab = {
					filePath: string;
					payload: PreviewPayload;
					matchesActive: boolean;
				};
				const byNormalized = new Map<string, RestoredTab>();
				const orderedTabs: RestoredTab[] = [];
				for (let index = 0; index < session.paths.length; index++) {
					const entry = results.get(index);
					if (!entry) continue;
					const isActiveCandidate = entry.rawPath === session.activePath || entry.payload.filePath === session.activePath;
					const existing = byNormalized.get(entry.payload.filePath);
					if (existing) {
						if (entry.payload.sequence >= existing.payload.sequence) {
							existing.payload = entry.payload;
						}
						if (isActiveCandidate) existing.matchesActive = true;
						continue;
					}
					const item: RestoredTab = {
						filePath: entry.payload.filePath,
						payload: entry.payload,
						matchesActive: isActiveCandidate,
					};
					byNormalized.set(entry.payload.filePath, item);
					orderedTabs.push(item);
				}

				if (orderedTabs.length === 0) {
					clearSession();
					bufferedEvents.current = [];
					releaseInFlight();
					setBusy(false);
					setSwitchError("");
					setPayload({ ...emptyPayload, error: undefined });
					return;
				}

				let activeItem = orderedTabs.find((item) => item.matchesActive) || orderedTabs[0];
				while (orderedTabs.length > 0 && lastBackendPath !== activeItem.filePath) {
					let res: PreviewPayload | null = null;
					try {
						res = await SetFile(activeItem.filePath);
					} catch {
						res = null;
					}
					if (!mounted || isReviewLocked()) return;
					if (res && res.sequence > 0 && !res.error && res.filePath) {
						activeItem.payload = res;
						lastBackendPath = res.filePath;
						break;
					}
					const failedIndex = orderedTabs.findIndex((item) => item.filePath === activeItem.filePath);
					if (failedIndex !== -1) orderedTabs.splice(failedIndex, 1);
					if (orderedTabs.length === 0) break;
					activeItem = orderedTabs.find((item) => item.filePath === lastBackendPath) || orderedTabs[0];
				}

				if (orderedTabs.length === 0) {
					clearSession();
					bufferedEvents.current = [];
					releaseInFlight();
					setBusy(false);
					setSwitchError("");
					setPayload({ ...emptyPayload, error: undefined });
					return;
				}

				let nextState: TabsState = { ...initialTabsState, nextId: tabsStateRef.current.nextId };
				let activeId: string | null = null;
				for (const item of orderedTabs) {
					const opened = openTab(nextState, item.filePath);
					nextState = opened.state;
					if (item.filePath === activeItem.filePath) activeId = opened.tab.id;
				}
				if (activeId) {
					nextState = activateTab(nextState, activeId).state;
				}

				const restoredPaths = nextState.tabs.map((tab) => tab.filePath);
				const samePaths =
					restoredPaths.length === session.paths.length &&
					restoredPaths.every((path, index) => path === session.paths[index]);
				releaseInFlight();
				commitTabs(nextState);
				if (!samePaths || activeItem.filePath !== session.activePath) {
					saveSession(restoredPaths, activeItem.filePath);
				}

				const activePayload = activeItem.payload;
				documentReceivedRef.current = true;
				if (activePayload.sequence > lastSequence.current) {
					lastSequence.current = activePayload.sequence;
					setBusy(false);
					setSwitchError("");
					applyRenderState(activePayload);
				} else {
					setBusy(false);
					setSwitchError("");
				}
				flushBufferedEvents(activeItem.filePath);
			} finally {
				releaseInFlight();
			}
		};

		const loadInitial = async () => {
			try {
				const next = await LoadMarkdown();
				window.clearTimeout(timeout);
				if (mounted) {
					initialLoadPendingRef.current = false;
					if (documentReceivedRef.current || tabsStateRef.current.tabs.length > 0) return;
					if (isEmptyConfigError(next.filePath, next.error)) {
						lastSequence.current = Math.max(lastSequence.current, next.sequence);
						if (userFileActionRef.current || inFlightSwitchRef.current > 0 || inFlightDialogRef.current > 0) {
							setBusy(false);
							setPayload({ ...next, error: undefined });
							return;
						}
						const session = loadSession();
						if (!session) {
							setBusy(false);
							setPayload({ ...next, error: undefined });
							return;
						}
						restorePendingRef.current = true;
						await enqueueFileOp(async () => {
							try {
								if (
									!mounted ||
									isReviewLocked() ||
									documentReceivedRef.current ||
									userFileActionRef.current ||
									tabsStateRef.current.tabs.length > 0 ||
									inFlightSwitchRef.current > 0 ||
									inFlightDialogRef.current > 0
								) {
									if (mounted && tabsStateRef.current.tabs.length === 0) setBusy(false);
									return;
								}
								await restoreSession(session, next);
							} finally {
								restorePendingRef.current = false;
							}
						});
						return;
					}
					if (lastSequence.current > 0 || inFlightSwitchRef.current > 0 || inFlightDialogRef.current > 0) return;
					if (next.filePath) {
						documentReceivedRef.current = true;
						const opened = openTab(tabsStateRef.current, next.filePath);
						commitTabs(opened.state);
						if (!next.error) persistSession(opened.state);
					}
					try {
						const saved = await GetUpdateResume();
						if (mounted && saved) {
							const state: Resume = JSON.parse(saved);
							if (state.version === next.version && state.revision === next.review?.revision) setResume(state);
						}
					} catch { /* Ignore malformed restart state. */ }
					if (mounted) applyPayload(next);
				}
			} catch (error) {
				if (mounted) {
					initialLoadPendingRef.current = false;
					showLoadError(error instanceof Error ? error.message : "Failed to load Markdown preview.");
				}
			} finally {
				window.clearTimeout(timeout);
			}
		};

		const handleUpdate = (next: PreviewPayload) => {
			if (!mounted) return;
			if (inFlightSwitchRef.current > 0) {
				bufferedEvents.current.push(next);
				return;
			}
			const active = getActiveTab(tabsStateRef.current);
			if (inFlightDialogRef.current > 0 && (!active || next.filePath !== active.filePath)) {
				bufferedEvents.current.push(next);
				return;
			}
			applyPayload(next);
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
		let receivedStatus = false;
		const handleUpdateStatus = (nextStatus: UpdateStatus) => {
			receivedStatus = true;
			if (mounted) {
				setUpdateStatus(current => current.sequence > nextStatus.sequence ? current : nextStatus);
			}
		};
		loadInitial();
		void (async () => {
			try {
				const [settings, status] = await Promise.all([GetUpdateSettings(), GetUpdateStatus()]);
				if (mounted) {
					setSettings(settings);
					if (!receivedStatus) setUpdateStatus(status);
				}
			} catch {
				if (mounted) {
					setUpdateStatus({
						...initialUpdateStatus,
						state: "failed",
						message: "无法读取更新设置。",
					});
				}
			}
		})();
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
			if (!Array.isArray(paths) || isInteractionLocked()) {
				return;
			}
			const targets = paths.map((p) => (typeof p === "string" ? p.trim() : "")).filter(Boolean);
			if (!targets.length) return;
			userFileActionRef.current = true;
			void enqueueFileOp(async () => {
				if (isInteractionLocked()) return;
				let openedCount = 0;
				let lastOpenedName = "";
				const failures: string[] = [];
				for (const target of targets) {
					const result = await runSwitch("open", () => SetFile(target), { suppressError: true });
					if (result.ok && result.payload) {
						openedCount++;
						lastOpenedName = fileBaseName(result.payload.filePath);
					} else {
						failures.push(result.error || target);
					}
				}
				if (openedCount > 0 && failures.length > 0) {
					setSwitchError("");
					setActionMessage(`已打开 ${openedCount} 份文档，当前：${lastOpenedName}；跳过 ${failures.length} 个无效文件`);
				} else if (openedCount > 0) {
					setSwitchError("");
					setActionMessage(openedCount > 1 ? `已打开 ${openedCount} 份文档，当前：${lastOpenedName}` : "File loaded.");
				} else if (failures.length > 0) {
					setSwitchError(failures[failures.length - 1]);
				}
			});
		};

		return Events.On("files-dropped", event => onDrop(event.data));
	}, []);

	useEffect(() => {
		document.documentElement.setAttribute("data-theme", theme);
		try {
			window.localStorage.setItem(themeStorageKey, theme);
		} catch {
			/* Ignore unavailable storage. */
		}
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
		const onKeyDown = (event: KeyboardEvent) => {
			if (document.querySelector("dialog[open]")) return;
			const tabCycleStep = getTabCycleStep(event);
			if (document.querySelector(".review-shell[data-reviewing=true]")) {
				if (event.ctrlKey && navigator.platform.startsWith("Mac") && event.key.toLowerCase() === "t") {
					event.preventDefault();
					dispatch("目录");
				}
				if (tabCycleStep !== null) event.preventDefault();
				if ((event.ctrlKey || event.metaKey) && ["p", "s", "o", "w"].includes(event.key.toLowerCase())) event.preventDefault();
				return;
			}
			if (isFullscreenShortcut(event)) {
				event.preventDefault();
				void toggleFullscreen();
				return;
			}
			if (tabCycleStep !== null) {
				event.preventDefault();
				dispatch(tabCycleStep > 0 ? "下一个标签" : "上一个标签");
				return;
			}
			if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === "ArrowLeft") {
				event.preventDefault();
				void navigateHistory(-1);
				return;
			}
			if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === "ArrowRight") {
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
				const target = event.target as HTMLElement | null;
				if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
					return;
				}
				event.preventDefault();
				const selection = document.getSelection();
				if (selection && previewRef.current) {
					selection.selectAllChildren(previewRef.current);
				}
				return;
			}
			const command = ({ o: "打开", s: "导出", p: "打印", t: "目录", w: "关闭标签" } as Record<string,string>)[key];
			if (command) {
				event.preventDefault();
				// Wails binds Command on macOS. Control is a separate shortcut there.
				if (navigator.platform.startsWith("Mac") && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey)
					dispatch(command);
			}
		};

		window.addEventListener("keydown", onKeyDown);

		return () => {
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
		addColorSwatches(root);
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
				if (isInteractionLocked() || switchingCountRef.current > 0) return;

				void enqueueFileOp(async () => {
					if (isInteractionLocked()) return;
					const prevTabId = tabsStateRef.current.activeId;
					try {
						const resolved = await ResolveWikiLink(href);
						if (!resolved) {
							setActionMessage(`Wiki link target not found: ${href}`);
							return;
						}
						const result = await runSwitch("wiki", () => SetFile(resolved));
						if (result.ok) {
							if (tabsStateRef.current.activeId !== prevTabId) {
								setActionMessage(`已切换到 ${fileBaseName(result.payload?.filePath || resolved)}`);
							} else {
								setActionMessage(`Navigated to ${resolved}  (Alt+← back, Alt+→ forward)`);
							}
						} else if (result.error) {
							setActionMessage(result.error);
						}
					} catch {
						setActionMessage(`Failed to resolve wiki link: ${href}`);
					}
				});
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


	const navigateHistory = (step: -1 | 1) => {
		if (isInteractionLocked() || switchingCountRef.current > 0) return Promise.resolve();
		return enqueueFileOp(async () => {
			if (isInteractionLocked()) return;
			const active = getActiveTab(tabsStateRef.current);
			if (!active) {
				setActionMessage(step < 0 ? "No previous page." : "No next page.");
				return;
			}
			const index = active.historyIndex + step;
			const path = active.history[index];
			const direction = step < 0 ? "back" : "forward";
			if (!path) {
				setActionMessage(step < 0 ? "No previous page." : "No next page.");
				return;
			}
			const result = await runSwitch("history", () => SetFile(path), { targetHistoryIndex: index });
			if (result.ok) {
				setActionMessage(`Navigated ${direction}  (Alt+← back, Alt+→ forward)`);
			} else if (result.error) {
				setActionMessage(result.error);
			}
		});
	};

	const loadFromPath = async (pathValue: string): Promise<boolean> => {
		const trimmed = pathValue.trim();
		if (!trimmed) {
			userFileActionRef.current = true;
			setSwitchError("Please enter a Markdown file path.");
			return false;
		}
		userFileActionRef.current = true;
		let succeeded = false;
		await enqueueFileOp(async () => {
			if (isInteractionLocked()) return;
			const result = await runSwitch("open", () => SetFile(trimmed));
			succeeded = result.ok;
			if (result.ok) {
				setActionMessage(result.created ? "File loaded." : `已切换到 ${fileBaseName(result.payload?.filePath || trimmed)}`);
			}
		});
		return succeeded;
	};

	const openMarkdownFile = () =>
		enqueueFileOp(async () => {
			if (isInteractionLocked()) return;
			const prevPath = getActiveTab(tabsStateRef.current)?.filePath ?? "";
			const result = await runSwitch("open", () => OpenMarkdownFile(), { buffer: "other" });
			if (result.ok && result.payload) {
				if (result.payload.filePath !== prevPath) {
					setActionMessage(result.created ? "File loaded." : `已切换到 ${fileBaseName(result.payload.filePath)}`);
				}
			}
		});

	const focusTabLater = (tabId: string) => {
		requestAnimationFrame(() => document.getElementById(`md-tab-${tabId}`)?.focus());
	};

	const selectTabNow = async (tabId: string, focusButton = false) => {
		if (isInteractionLocked()) return;
		const current = tabsStateRef.current;
		const target = current.tabs.find((tab) => tab.id === tabId);
		if (!target) return;
		if (current.activeId === tabId) {
			if (focusButton) focusTabLater(tabId);
			return;
		}
		const result = await runSwitch("activate", () => SetFile(target.filePath), { targetTabId: tabId });
		if (result.ok) {
			setActionMessage("");
			if (focusButton) focusTabLater(tabId);
		}
	};

	const selectTab = (tabId: string, focusButton = false) =>
		enqueueFileOp(() => selectTabNow(tabId, focusButton));

	const cycleTabNow = async (step: -1 | 1, focusButton = false) => {
		if (isInteractionLocked()) return;
		const current = tabsStateRef.current;
		const firstId = cycleTabId(current, step);
		if (!firstId) return;
		const len = current.tabs.length;
		const startIndex = current.tabs.findIndex((tab) => tab.id === current.activeId);
		const originIndex = startIndex === -1 ? 0 : startIndex;
		const skippedLabels: string[] = [];
		let lastError = "";
		for (let offset = 1; offset < len; offset++) {
			const candidate = current.tabs[(originIndex + offset * step + len) % len];
			const result = await runSwitch("activate", () => SetFile(candidate.filePath), {
				targetTabId: candidate.id,
				suppressError: true,
			});
			if (result.ok) {
				if (skippedLabels.length > 0) {
					setSwitchError(`无法切换到 ${skippedLabels.join("、")}：${lastError}（已跳过至 ${fileBaseName(candidate.filePath)}）`);
				} else {
					setActionMessage("");
				}
				if (focusButton) focusTabLater(candidate.id);
				return;
			}
			skippedLabels.push(fileBaseName(candidate.filePath));
			lastError = result.error || "Failed to load Markdown file.";
		}
		if (lastError) setSwitchError(lastError);
	};

	const cycleTab = (step: -1 | 1, focusButton = false) =>
		enqueueFileOp(() => cycleTabNow(step, focusButton));

	const closeTabByIdNow = async (tabId: string, restoreFocus = false) => {
		if (isInteractionLocked()) return;
		const current = tabsStateRef.current;
		const closedIndex = current.tabs.findIndex((tab) => tab.id === tabId);
		if (closedIndex === -1) return;
		const plan = closeTab(current, tabId);
		if (plan.shouldCloseWindow) {
			clearSession();
			void Window.Close();
			return;
		}
		const hadFocus = restoreFocus || !!document.activeElement?.closest(`[data-tab-id="${tabId}"]`);
		const closingTab = current.tabs[closedIndex];
		if (current.activeId !== tabId) {
			commitTabs(plan.state);
			persistSession(plan.state);
			commitClosedTabs(rememberClosed(closedTabsRef.current, { filePath: closingTab.filePath, scrollY: closingTab.scrollY }));
			if (hadFocus && plan.state.tabs.length > 0) {
				const focusTarget = plan.state.tabs[Math.min(closedIndex, plan.state.tabs.length - 1)];
				focusTabLater(focusTarget.id);
			}
			return;
		}
		const closingScrollY = currentLeavingScrollY() ?? closingTab.scrollY;
		const candidates = [
			plan.nextActiveTab,
			...plan.state.tabs.filter((tab) => tab.id !== plan.nextActiveTab?.id),
		].filter((tab): tab is NonNullable<typeof plan.nextActiveTab> => !!tab);
		const skippedLabels: string[] = [];
		let lastError = "";
		for (const candidate of candidates) {
			const result = await runSwitch("close-activate", () => SetFile(candidate.filePath), {
				closingTabId: tabId,
				targetTabId: candidate.id,
				suppressError: true,
			});
			if (result.ok) {
				commitClosedTabs(rememberClosed(closedTabsRef.current, { filePath: closingTab.filePath, scrollY: closingScrollY }));
				if (skippedLabels.length > 0) {
					setSwitchError(`已跳过无法读取的标签（${skippedLabels.join("、")}）：${lastError}`);
				} else {
					setActionMessage("");
				}
				if (hadFocus) focusTabLater(candidate.id);
				return;
			}
			skippedLabels.push(fileBaseName(candidate.filePath));
			lastError = result.error || "Failed to load Markdown file.";
		}
		if (lastError) {
			setSwitchError(`无法关闭当前标签，其余标签读取失败：${lastError}`);
		}
	};

	const closeTabById = (tabId: string, restoreFocus = false) =>
		enqueueFileOp(() => closeTabByIdNow(tabId, restoreFocus));

	const closeActiveTab = () =>
		enqueueFileOp(async () => {
			if (isInteractionLocked()) return;
			const active = getActiveTab(tabsStateRef.current);
			if (!active) return;
			await closeTabByIdNow(active.id, !!document.activeElement?.closest(".md-tab-list"));
		});

	const reopenClosedTab = (filePath?: string) =>
		enqueueFileOp(async () => {
			if (isInteractionLocked()) return;
			const { entry } = takeClosed(closedTabsRef.current, filePath);
			if (!entry) return;
			const current = tabsStateRef.current;
			const alreadyOpen = current.tabs.find((tab) => tab.filePath === entry.filePath);
			if (alreadyOpen) {
				forgetClosed(entry.filePath);
				if (alreadyOpen.id === current.activeId) return;
				const result = await runSwitch("activate", () => SetFile(alreadyOpen.filePath), {
					targetTabId: alreadyOpen.id,
					suppressError: true,
				});
				if (result.ok) {
					setActionMessage(`已切换到 ${fileBaseName(alreadyOpen.filePath)}`);
				} else if (result.error) {
					setSwitchError(`无法重新打开 ${fileBaseName(alreadyOpen.filePath)}：${result.error}`);
				}
				return;
			}
			const result = await runSwitch("open", () => SetFile(entry.filePath), {
				suppressError: true,
				restoreScrollY: entry.scrollY,
			});
			if (result.ok && result.payload) {
				forgetClosed(entry.filePath);
				setActionMessage(
					result.created
						? `已重新打开 ${fileBaseName(result.payload.filePath)}`
						: `已切换到 ${fileBaseName(result.payload.filePath)}`,
				);
				return;
			}
			if (isReviewLocked()) return;
			forgetClosed(entry.filePath);
			const message = result.error || "Failed to load Markdown file.";
			setSwitchError(`无法重新打开 ${fileBaseName(entry.filePath)}：${message}`);
		});

	const handlePathSubmit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const ok = await loadFromPath(pathDraft);
		if (ok) {
			setPathDraft("");
			setPathInputOpen(false);
		}
	};

	const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, tabId: string) => {
		if (isInteractionLocked() || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		const list = tabsStateRef.current.tabs;
		if (event.key === "ArrowRight") {
			event.preventDefault();
			event.stopPropagation();
			void cycleTab(1, true);
		} else if (event.key === "ArrowLeft") {
			event.preventDefault();
			event.stopPropagation();
			void cycleTab(-1, true);
		} else if (event.key === "Home" && list.length > 0) {
			event.preventDefault();
			event.stopPropagation();
			void selectTab(list[0].id, true);
		} else if (event.key === "End" && list.length > 0) {
			event.preventDefault();
			event.stopPropagation();
			void selectTab(list[list.length - 1].id, true);
		} else if (event.key === "Delete" || event.key === "Backspace") {
			event.preventDefault();
			event.stopPropagation();
			void closeTabById(tabId, true);
		}
	};

	const exportHtml = async () => {
		if (switchingCountRef.current > 0 || isInteractionLocked() || !loadedRef.current) return;
		await enqueueFileOp(async () => {
			if (isInteractionLocked() || !loadedRef.current) return;
			try {
				const saved = await ExportHTMLWithDialog();
				if (saved) {
					setActionMessage(`Exported HTML to: ${saved}`);
				}
			} catch (error) {
				const message = error instanceof Error ? error.message : "Export failed.";
				setActionMessage(message);
			}
		});
	};

	const printToPdf = () => {
		if (switchingCountRef.current > 0 || isInteractionLocked() || !loadedRef.current) return;
		document.documentElement.classList.add("printing");
		PrintPreview();
		document.documentElement.classList.remove("printing");
		setActionMessage("Print dialog opened.");
	};

	const toggleToc = () => {
		setTocVisible((current) => {
			const next = !current;
			setActionMessage(next ? "Table of Contents shown." : "Table of Contents hidden.");
			return next;
		});
	};

	const toggleFullscreen = async () => {
		try {
			const isFullscreen = await Window.IsFullscreen();
			if (isFullscreen) {
				Window.UnFullscreen();
				setActionMessage("Exited full screen.");
				return;
			}

			Window.Fullscreen();
			setActionMessage("Entered full screen.");
		} catch {
			setActionMessage("Failed to toggle full screen.");
		}
	};

	useEffect(() => {
		if (!resume || restored.current || busy || resume.mode !== "阅读") return;
		const frame = requestAnimationFrame(() => {
			window.scrollTo(0, resume.scroll);
			restored.current = true;
		});
		return () => cancelAnimationFrame(frame);
	}, [resume, busy]);

	const checkForUpdates = async () => {
		setShowUpdate(true);
		if (updateStatus.state === "ready") return;
		setUpdateStatus(s => ({...s, state:"checking", message:"正在检查更新…"}));
		try { setUpdateStatus(await CheckForUpdates(true)); }
		catch (e) { setUpdateStatus(s => ({...s, state:"failed", message:String(e)})); }
	};
	const installStagedUpdate = async () => {
		if (switchingCountRef.current > 0 || busy || payload.review?.updated) return;
		setShowUpdate(true);
		const position = reviewPosition.current;
		const saved: Resume = payload.review && position && position.mode !== "阅读" ? position :
			{mode:"阅读", scroll:window.scrollY, index:0, source:false, version:payload.version, revision:payload.review?.revision};
		try { setUpdateStatus(await InstallStagedUpdate(JSON.stringify(saved))); }
		catch (e) { setUpdateStatus(s => ({...s, state:"failed", message:String(e)})); }
	};
	const changeSetting = (operation: Promise<main.UpdateSettings>) =>
		operation.then(setSettings).catch(() => setActionMessage("无法保存更新设置，请重试。"));

	useEffect(() => {
		if (!actionMessage) return;
		const timer = window.setTimeout(() => setActionMessage(""), 4000);
		return () => window.clearTimeout(timer);
	}, [actionMessage]);

	const reading = !payload.review?.epoch || reviewMode === "阅读";
	readingRef.current = reading;
	const activeTab = getActiveTab(tabsState);
	const labels = useMemo(() => tabDisplayLabels(tabsState.tabs), [tabsState.tabs]);
	const hasTabs = tabsState.tabs.length > 0;
	const canToggleToc = reading || reviewMode !== "对照";
	const loaded = !!payload.filePath && !payload.error && !busy;
	loadedRef.current = loaded;
	const ready = updateStatus.state === "ready";
	const available = ready || updateStatus.state === "available";
	const updating = ["checking", "downloading", "installing"].includes(updateStatus.state);
	const installable = !navigator.platform.startsWith("Linux");
	const canInstall = ready && !busy && !switching && !payload.review?.updated;

	useLayoutEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		const updateOffset = () => {
			const shell = tabBarShellRef.current;
			const height = hasTabs && shell ? Math.ceil(shell.getBoundingClientRect().height) : 0;
			root.style.setProperty("--md-tabbar-offset", `${height}px`);
		};
		updateOffset();
		if (!hasTabs || !tabBarShellRef.current || typeof ResizeObserver === "undefined") {
			return;
		}
		const observer = new ResizeObserver(updateOffset);
		observer.observe(tabBarShellRef.current);
		return () => observer.disconnect();
	}, [hasTabs, pathInputOpen]);

	useLayoutEffect(() => {
		if (pendingScrollRestore.current === null) return;
		const target = pendingScrollRestore.current;
		pendingScrollRestore.current = null;
		window.scrollTo(0, target);
	}, [tabsState.activeId, payload.filePath, payload.sequence]);

	useLayoutEffect(() => {
		const list = tabListRef.current;
		const activeId = tabsState.activeId;
		if (!list || !activeId) return;

		const ensureActiveTabVisible = () => {
			const tab = list.querySelector<HTMLElement>(`[data-tab-id="${activeId}"]`);
			if (!tab) return;
			const listRect = list.getBoundingClientRect();
			const tabRect = tab.getBoundingClientRect();
			const current = list.scrollLeft;
			const tabStart = current + tabRect.left - listRect.left;
			const tabEnd = tabStart + tabRect.width;
			let next = current;
			if (tabStart < current) {
				next = tabStart;
			} else if (tabEnd > current + list.clientWidth) {
				next = tabEnd - list.clientWidth;
			}
			if (Math.abs(next - current) > 0.5) {
				list.scrollLeft = Math.max(0, next);
			}
		};

		ensureActiveTabVisible();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(ensureActiveTabVisible);
		observer.observe(list);
		const activeElement = list.querySelector<HTMLElement>(`[data-tab-id="${activeId}"]`);
		if (activeElement) observer.observe(activeElement);
		return () => observer.disconnect();
	}, [tabsState.activeId, tabsState.tabs.length, activeTabRevealSeq]);

	useEffect(() => {
		if (pathInputOpen) {
			pathInputRef.current?.focus();
		}
	}, [pathInputOpen]);

	useEffect(() => {
		if (!tabMenuOpen) return;
		const closeOnOutsidePointer = (event: PointerEvent) => {
			const target = event.target as Element | null;
			if (!target?.closest(".md-tab-menu")) {
				setTabMenuOpen(false);
			}
		};
		const closeOnEscape = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			setTabMenuOpen(false);
			requestAnimationFrame(() => tabMenuButtonRef.current?.focus());
		};
		document.addEventListener("pointerdown", closeOnOutsidePointer, true);
		document.addEventListener("keydown", closeOnEscape, true);
		return () => {
			document.removeEventListener("pointerdown", closeOnOutsidePointer, true);
			document.removeEventListener("keydown", closeOnEscape, true);
		};
	}, [tabMenuOpen]);

	useEffect(() => {
		if (!hasTabs) setTabMenuOpen(false);
	}, [hasTabs]);

	useEffect(() => {
		const sync = () => setDialogOpen(!!document.querySelector("dialog[open]"));
		sync();
		if (typeof MutationObserver === "undefined") return;
		const observer = new MutationObserver(sync);
		observer.observe(document.body, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ["open"],
		});
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		if (!payload.review?.epoch && activeTab) {
			void Window.SetTitle(activeTab.title);
		}
	}, [payload.review?.epoch, activeTab?.title]);

	const closedLabels = useMemo(
		() => tabDisplayLabels(closedTabs.map((entry, index) => ({ id: String(index), filePath: entry.filePath }))),
		[closedTabs],
	);
	const recentClosedCommands = useMemo(() => {
		const entries: Record<string, { label?: string; hidden: boolean; run: () => void; enabled: boolean }> = {};
		for (let index = 0; index < maxClosedTabs; index++) {
			const entry = closedTabs[index];
			entries[`最近关闭${index + 1}`] = entry
				? {
						run: () => void reopenClosedTab(entry.filePath),
						label: closedLabels.get(String(index)) || fileBaseName(entry.filePath),
						enabled: reading && !dialogOpen,
						hidden: false,
					}
				: {
						run: () => {},
						enabled: false,
						hidden: true,
					};
		}
		return entries;
	}, [closedTabs, closedLabels, reading, dialogOpen]);

	const dispatch = useNativeMenu("app", {
		打开: { run: () => void openMarkdownFile(), enabled: reading },
		关闭标签: { run: () => void closeActiveTab(), enabled: reading && hasTabs },
		重新打开关闭的标签页: { run: () => void reopenClosedTab(), enabled: reading && !dialogOpen && closedTabs.length > 0 },
		...recentClosedCommands,
		导出: { run: () => void exportHtml(), enabled: reading && loaded && !switching },
		打印: { run: printToPdf, enabled: reading && loaded && !switching },
		目录: { run: toggleToc, enabled: canToggleToc, checked: tocVisible && canToggleToc },
		全屏: { run: toggleFullscreen },
		Light: { run: () => setTheme("github-light"), checked: theme === "github-light" },
		Dark: { run: () => setTheme("github-dark"), checked: theme === "github-dark" },
		Sepia: { run: () => setTheme("github-sepia"), checked: theme === "github-sepia" },
		后退: { run: () => void navigateHistory(-1), enabled: reading && !switching && !!activeTab && activeTab.historyIndex > 0 },
		前进: { run: () => void navigateHistory(1), enabled: reading && !switching && !!activeTab && activeTab.historyIndex + 1 < activeTab.history.length },
		上一个标签: { run: () => void cycleTab(-1), enabled: reading && tabsState.tabs.length > 1 },
		下一个标签: { run: () => void cycleTab(1), enabled: reading && tabsState.tabs.length > 1 },
		更新入口: {run: () => {}, label: available ? "更新 •" : "更新"},
		检查更新: {run: checkForUpdates, enabled: !updating, label: updating ? updateStatus.message : ready ? "新版 " + updateStatus.latestVersion + " 已就绪" : "检查更新…"},
		更新内容: {run: () => setShowUpdate(true), enabled: available, hidden: !available, label: "查看更新内容…"},
		重启安装: {run: installStagedUpdate, enabled: canInstall, hidden: !ready, label: "立即重启并安装"},
		自动更新: {run: () => changeSetting(SetAutoUpdateEnabled(!settings.autoUpdateEnabled)), checked: settings.autoUpdateEnabled},
		退出安装: {run: () => changeSetting(SetInstallOnExit(!settings.installOnExit)), checked: settings.installOnExit, hidden: !installable},
		当前版本: {run: () => {}, enabled:false, label: "当前版本 " + (updateStatus.currentVersion || "开发版")},
	});

	const alertMessage = switchError || payload.error || (payload.review?.error ? `Review baseline unavailable: ${payload.review.error}` : "");
	const showToc = toc.length > 0 && tocVisible;
	const paper = (
		<>
			<FrontmatterTable frontmatter={frontmatterData} />
			<div ref={previewRef} className={`markdown-body theme-${theme}`} dangerouslySetInnerHTML={{ __html: contentHtml }} />
		</>
	);

	return (
		<div ref={rootRef} className={`min-h-screen transition-colors duration-200 md-preview-root theme-shell-${theme}${hasTabs ? " has-tabs" : ""}`}>
			{showUpdate && <UpdateDialog status={updateStatus} auto={settings.autoUpdateEnabled && settings.installOnExit}
				onClose={() => setShowUpdate(false)} onRetry={checkForUpdates}
				onAuto={async () => {
					const enable = !(settings.autoUpdateEnabled && settings.installOnExit);
					setSettings(await SetAutomaticInstallation(enable));
				}}
				onInstall={async () => {
					if (!canInstall) throw new Error(switchingCountRef.current > 0 ? "正在切换文档，请稍后再安装。" : "请先完成当前审阅，或返回阅读后再安装。");
					await installStagedUpdate();
				}}
				onDefer={async skip => {
					await DeferUpdate(updateStatus.latestVersion, skip);
					setShowUpdate(false);
				}} />}

			{hasTabs ? (
				<div ref={tabBarShellRef} className="md-tabbar-shell">
					<header className="md-tabbar" aria-label="文档标签栏">
						<div className="md-tabbar-row">
							<div ref={tabListRef} className="md-tab-list" role="tablist" aria-label="已打开的文档">
								{tabsState.tabs.map((tab) => {
									const isActive = tab.id === tabsState.activeId;
									const label = labels.get(tab.id) || tab.title;
									return (
										<div key={tab.id} data-tab-id={tab.id} className={`md-tab ${isActive ? "is-active" : ""}`}>
											<button
												type="button"
												role="tab"
												id={`md-tab-${tab.id}`}
												className="md-tab-button"
												aria-selected={isActive}
												aria-controls="md-tab-panel"
												tabIndex={isActive ? 0 : -1}
												title={tab.filePath}
												disabled={!reading}
												onClick={() => void selectTab(tab.id)}
												onKeyDown={(event) => handleTabKeyDown(event, tab.id)}
											>
												{tabFileIcon}
												<span className="md-tab-label">{label}</span>
											</button>
											<button
												type="button"
												className="md-tab-close"
												aria-label={`关闭 ${label}`}
												title={`关闭 ${tab.filePath}`}
												disabled={!reading}
												onMouseDown={(event) => event.stopPropagation()}
												onClick={(event) => {
													event.stopPropagation();
													void closeTabById(tab.id);
												}}
											>
												×
											</button>
										</div>
									);
								})}
							</div>
							<div className="md-tab-actions">
								<button
									type="button"
									className="md-tab-action md-tab-action-open"
									aria-label="打开文件"
									title="打开文件 (Ctrl+O)"
									disabled={!reading}
									onClick={() => {
										setTabMenuOpen(false);
										void openMarkdownFile();
									}}
								>
									{plusIcon}
									<span>打开</span>
								</button>
								<button
									type="button"
									className="md-tab-action"
									aria-label="输入路径打开"
									aria-expanded={pathInputOpen}
									title="输入文件路径打开"
									disabled={!reading}
									onClick={() => {
										setTabMenuOpen(false);
										setPathInputOpen((open) => !open);
									}}
								>
									路径
								</button>
								<div className="md-tab-menu">
									<button
										ref={tabMenuButtonRef}
										type="button"
										className="md-tab-action md-tab-menu-button"
										aria-label="全部标签"
										title="列出全部标签"
										aria-haspopup="menu"
										aria-expanded={tabMenuOpen}
										disabled={!reading}
										onClick={() => {
											setPathInputOpen(false);
											setTabMenuOpen((open) => !open);
										}}
									>
										{chevronDownIcon}
									</button>
									{tabMenuOpen ? (
										<ul className="md-tab-menu-list" role="menu" aria-label="全部标签">
											{tabsState.tabs.map((tab) => {
												const isActive = tab.id === tabsState.activeId;
												const label = labels.get(tab.id) || tab.title;
												return (
													<li key={tab.id} role="presentation">
														<button
															type="button"
															role="menuitemradio"
															aria-checked={isActive}
															className={`md-tab-menu-item ${isActive ? "is-active" : ""}`}
															title={tab.filePath}
															disabled={!reading}
															onClick={() => {
																setTabMenuOpen(false);
																void selectTab(tab.id, true);
															}}
														>
															{tabFileIcon}
															<span className="md-tab-menu-text">
																<span className="md-tab-menu-label">{label}</span>
																<span className="md-tab-menu-path">{tab.filePath}</span>
															</span>
														</button>
													</li>
												);
											})}
										</ul>
									) : null}
								</div>
							</div>
						</div>
						{pathInputOpen ? (
							<form className="md-path-form" onSubmit={(event) => void handlePathSubmit(event)}>
								<input
									ref={pathInputRef}
									type="text"
									className="md-path-input"
									aria-label="Markdown 文件路径"
									placeholder="输入 .md 或 .markdown 文件路径…"
									value={pathDraft}
									disabled={!reading}
									onChange={(event) => setPathDraft(event.target.value)}
									onKeyDown={(event) => {
										if (event.key === "Escape") {
											event.stopPropagation();
											setPathInputOpen(false);
										}
									}}
								/>
								<button type="submit" className="md-tab-action md-tab-action-primary" title="按输入路径打开" disabled={!reading}>
									打开路径
								</button>
								<button
									type="button"
									className="md-tab-action"
									title="取消路径输入"
									onClick={() => setPathInputOpen(false)}
								>
									取消
								</button>
							</form>
						) : null}
					</header>
				</div>
			) : null}

			<div className="md-app-body">
				{busy || actionMessage ? (
					<div className="md-preview-status md-preview-panel" role="status">
						{busy ? statusUnknown : actionMessage}
					</div>
				) : null}

				{alertMessage ? (
					<div
						role="alert"
						className="fixed left-6 right-6 z-40 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 shadow-md"
						style={{ bottom: busy || actionMessage ? "48px" : "4px" }}
					>
						{alertMessage}
					</div>
				) : null}

				{!hasTabs && !busy ? (
					<section className="md-preview-panel md-preview-main-panel">
						<div className="md-empty-state">
							<h1 className="md-empty-title">尚未打开 Markdown 文档</h1>
							<p className="md-empty-hint">选择文件、拖入一个或多个 Markdown 文件，或输入路径打开。</p>
							<div className="md-empty-actions">
								<button
									type="button"
									className="md-tab-action md-tab-action-primary"
									aria-label="打开文件"
									title="打开文件 (Ctrl+O)"
									onClick={() => void openMarkdownFile()}
								>
									打开文件…
								</button>
							</div>
							<form className="md-path-form" onSubmit={(event) => void handlePathSubmit(event)}>
								<input
									type="text"
									className="md-path-input"
									aria-label="Markdown 文件路径"
									placeholder="输入 .md 或 .markdown 文件路径…"
									value={pathDraft}
									onChange={(event) => setPathDraft(event.target.value)}
								/>
								<button type="submit" className="md-tab-action md-tab-action-primary" title="按输入路径打开">
									打开路径
								</button>
							</form>
						</div>
					</section>
				) : payload.review?.epoch ? (
					<div id="md-tab-panel" role="tabpanel" aria-labelledby={activeTab ? `md-tab-${activeTab.id}` : undefined}>
						<Review key={payload.review.epoch} status={payload.review} theme={theme}
							filePath={payload.filePath} version={payload.version} onPayload={applyPayload}
							tocVisible={tocVisible} onMode={setReviewMode} resume={resume} position={reviewPosition}
							fileBusy={switching}>
							{paper}
						</Review>
					</div>
				) : (
					<div
						id={hasTabs ? "md-tab-panel" : undefined}
						role={hasTabs ? "tabpanel" : undefined}
						aria-labelledby={hasTabs && activeTab ? `md-tab-${activeTab.id}` : undefined}
						className={`md-preview-content-layout ${showToc ? "" : "is-single-column"}`}
					>
						<section className="md-preview-main-panel" aria-busy={switching || undefined}>
							{paper}
						</section>

						{showToc ? (
							<aside className="md-preview-toc">
								<h2 className="mb-3 text-sm font-semibold">目录</h2>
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
