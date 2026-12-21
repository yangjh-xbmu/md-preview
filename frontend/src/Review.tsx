import type { Resume } from "./UpdateDialog";
import { useNativeMenu } from "./nativeMenu";
import { Window } from "/wails/runtime.js";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
	BeginReview,
	EndReview,
	ClearBaseline,
	MarkReviewed,
	LoadMarkdown,
	ReviewSources,
} from "../bindings/github.com/yangjh-xbmu/md-preview/app";
import type * as main from "../bindings/github.com/yangjh-xbmu/md-preview/models";
import { buildReviewDiff, type ReviewChange } from "./reviewDiff";
import { mountReadingMarkers, renderDocument } from "./reviewRender";
import { renderMermaidBlocks, type PreviewTheme } from "./mermaid";
import "./review.css";

type Session = { pair: main.ReviewPair; changes: ReviewChange[] };
type Props = {
	status: main.ReviewStatus;
	theme: PreviewTheme;
	children: ReactNode;
	filePath: string;
	version: string;
	onPayload: (p: main.PreviewPayload) => void;
	tocVisible: boolean;
	onMode: (mode: string) => void;
	resume?: Resume;
	position: {current: Resume | undefined};
	fileBusy: boolean;
};
export default function Review({
	status,
	theme,
	children,
	filePath,
	version,
	onPayload,
	tocVisible,
	onMode,
	resume,
	position,
	fileBusy,
}: Props) {
	const [session, setSession] = useState<Session>();
	const [split, setSplit] = useState(false);
	const [source, setSource] = useState(false);
	const [index, setIndex] = useState(0);
	const [count, setCount] = useState<number>();
	const [failed, setFailed] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [outline, setOutline] = useState<HTMLElement[]>([]);
	const [chapter, setChapter] = useState(0);
	const content = useRef<HTMLDivElement>(null);
	const reading = useRef<HTMLElement>(null);
	const gutter = useRef<HTMLDivElement>(null);
	const confirm = useRef<HTMLDialogElement>(null);
	const scroll = useRef<number>();
	const running = useRef(false);
	const fileBusyRef = useRef(fileBusy);
	fileBusyRef.current = fileBusy;
	const anchors = useRef<(HTMLElement | undefined)[]>([]);
	const targets = useRef<HTMLElement[]>([]);
	const changes = session?.changes ?? [];
	const current = changes[index];
	const title = filePath.split(/[\\/]/).pop();
	const disabled = busy || fileBusy || !!status.error || status.cleared;
	const comparing = !!session;
	useEffect(() => {
		if (busy || comparing || !status.pending || status.error) return;
		let live = true;
		let cleanup: (() => void) | undefined;
		setCount(undefined);
		ReviewSources(status.epoch)
			.then((pair) => {
				const body = reading.current?.querySelector<HTMLElement>(".markdown-body");
				if (!live || !body || !gutter.current) return;
				const edits = buildReviewDiff(pair);
				cleanup = mountReadingMarkers(body, gutter.current, pair, edits);
				setCount(edits.length);
			})
			.catch(() => {
				if (live) setError("无法定位页边变更，请从审阅菜单打开修订。");
			});
		return () => {
			live = false;
			cleanup?.();
		};
	}, [busy, comparing, status.epoch, status.revision, status.pending, status.error, version]);

	async function run(action: () => Promise<void>) {
		if (running.current) return;
		running.current = true;
		setBusy(true);
		setError("");
		try {
			await action();
		} catch (e) {
			setError(String(e));
		} finally {
			running.current = false;
			setBusy(false);
		}
	}
	async function reload() {
		const p = await LoadMarkdown();
		if (p.review?.epoch === status.epoch) onPayload(p);
	}
	function open(compare: boolean, latest = false, saved?: Resume) {
		if (fileBusyRef.current) return;
		if (session && !latest) {
			setSplit(compare);
			return;
		}
		if (!session) scroll.current = saved?.scroll ?? window.scrollY;
		void run(async () => {
			const pair = await BeginReview(status.epoch);
			try {
				const changes = buildReviewDiff(pair);
				setSession({ pair, changes });
				setIndex(Math.max(0, Math.min(saved?.index ?? 0, changes.length - 1)));
				setSplit(compare);
				setSource(saved?.source ?? false);
			} catch (e) {
				setSession(undefined);
				await EndReview(pair.token);
				throw e;
			}
			if (latest || status.updated) await reload();
		});
	}
	const restored = useRef(false);
	useEffect(() => {
		if (!resume || restored.current || resume.mode === "阅读" || !status.pending || resume.version !== version || resume.revision !== status.revision) return;
		restored.current = true;
		open(resume.mode === "对照", false, resume);
	}, [resume, version, status.revision, status.pending]);
	function finish(action: "clear" | "mark" | "close") {
		if (fileBusyRef.current) return;
		void run(async () => {
			if (action === "clear") {
				await ClearBaseline(status.epoch, status.revision);
				confirm.current?.close();
			} else if (session) {
				if (action === "mark") await MarkReviewed(session.pair.token);
				else await EndReview(session.pair.token);
			}
			setSession(undefined);
			setSource(false);
			setSplit(false);
			if (action !== "close") await reload();
		});
	}
	useLayoutEffect(() => {
		if (!busy && !session && scroll.current !== undefined) {
			reading.current?.focus({ preventScroll: true });
			window.scrollTo(0, scroll.current);
			scroll.current = undefined;
		}
	}, [busy, session]);
	useEffect(() => {
		function key(e: KeyboardEvent) {
			if (!session || busy || document.querySelector("dialog[open]") || e.altKey || e.metaKey || e.ctrlKey || e.isComposing)
				return;
			if (e.key === "Escape") finish("close");
			else if (e.key === "j" || e.key === "k")
				setIndex((i) => Math.max(0, Math.min(changes.length - 1, i + (e.key === "j" ? 1 : -1))));
			else return;
			e.preventDefault();
		}
		document.addEventListener("keydown", key);
		return () => document.removeEventListener("keydown", key);
	});
	useLayoutEffect(() => {
		const node = content.current;
		if (!node || !session) return;
		try {
			setFailed(false);
			const result = renderDocument(session.pair, session.changes, split, source);
			targets.current = result.targets;
			anchors.current = result.anchors;
			node.replaceChildren(result.dom);
			node.focus({ preventScroll: true });
			if (!source) void renderMermaidBlocks(node, theme, true);
		} catch {
			setFailed(true);
			targets.current = [];
			node.textContent = "排版失败，请切换到源码核查。";
		}
	}, [session, split, source, theme]);
	useLayoutEffect(() => {
		const node = session ? content.current : reading.current;
		const headings = Array.from(node?.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6") ?? []);
		setOutline(headings);
		setChapter(0);
	}, [session, split, source, theme, comparing ? "" : version]);
	useLayoutEffect(() => {
		const row = targets.current[index];
		if (!session || !row) return;
		setChapter(
			Math.max(
				0,
				outline.findLastIndex(
					(h) => row.contains(h) || !!(h.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING),
				),
			),
		);
		row.dataset.active = "true";
		const anchor = anchors.current[index] ?? row;
		anchor.dataset.selected = "true";
		anchor.scrollIntoView({ block: "nearest" });
		const reveal = () => anchor.scrollIntoView({ block: "nearest" });
		window.addEventListener("resize", reveal);
		return () => {
			delete row.dataset.active;
			delete anchor.dataset.selected;
			window.removeEventListener("resize", reveal);
		};
	}, [session, index, split, source, theme, outline]);

	const mode = !session ? "阅读" : split ? "对照" : "修订";
	const progress = current ? `第 ${index + 1} 处，共 ${changes.length} 处` : "";
	const badge = status.cleared ? "基线已清除" : session ? progress || "暂无待审变化"
		: status.pending ? (count === undefined ? "有变更" : count + " 处变更") : "";
	const updated = !!session && status.updated;
	const showOutline = !split && tocVisible && outline.length > 0;
	const canReview = !disabled && (!!session || status.pending);
	useLayoutEffect(() => {
		onMode(mode);
		position.current = {mode, index, source, scroll: scroll.current ?? 0, version, revision:status.revision};
		return () => { position.current = undefined; };
	}, [mode, onMode, index, source, version, status.revision]);
	useEffect(() => {
		void Window.SetTitle([title, badge, updated && "有新版本"].filter(Boolean).join(" · "));
	}, [title, badge, updated]);
	useNativeMenu("review", {
		阅读: { run: () => finish("close"), enabled: comparing && !busy, checked: !comparing },
		修订: { run: () => open(false), enabled: canReview, checked: comparing && !split },
		对照: { run: () => open(true), enabled: canReview, checked: split },
		排版: { run: () => setSource(false), enabled: comparing && !busy, checked: comparing && !source },
		源码: { run: () => setSource(true), enabled: comparing && !busy, checked: source },
		上一处: { run: () => setIndex(index - 1), enabled: comparing && !busy && index > 0 },
		下一处: { run: () => setIndex(index + 1), enabled: !busy && index + 1 < changes.length },
		查看最新变化: { run: () => open(split, true), enabled: updated && !disabled },
		标记已阅: { run: () => finish("mark"), enabled: !disabled && !!current && !failed },
		清除基线: { run: () => confirm.current?.showModal(), enabled: !!status.revision && !busy && !fileBusy && !status.cleared },
	});

	const indicator = (
		<span role="status" className="review-indicator">
			<span>{badge}</span>{updated && <span>有新版本</span>}
		</span>
	);
	return (
		<div className="review-shell" data-reviewing={comparing} data-split={split}>
			{error && !confirm.current?.open && <div className="review-warning" role="alert">{error}</div>}
			{!split && <div className={updated || status.cleared ? "review-notice" : "sr-only"}>{indicator}</div>}
			<div className={"review-workspace md-preview-content-layout" + (showOutline ? "" : " is-single-column")}>
				<section className="md-preview-panel md-preview-main-panel review-reading" hidden={comparing} ref={reading} tabIndex={-1}>
					{children}
					<div ref={gutter} className="review-gutter" />
				</section>
				{session && (
					<section className={"md-preview-panel md-preview-main-panel " + (split ? "review-spread" : "review-paper")}>
						{split && <div className="review-headings">
							<b>上次已阅</b><b><span>{updated ? "展示版本" : "当前版本"}</span>{indicator}</b>
						</div>}
						{!current && <p>暂无待审变化</p>}
						<div className={"markdown-body theme-" + theme} ref={content} tabIndex={-1} />
					</section>
				)}
				{showOutline && (
					<aside className="md-preview-toc md-preview-panel">
						<h2 className="mb-3 text-sm font-semibold">目录</h2>
						<nav aria-label="Table of contents">
							<ul className="space-y-1">
								{outline.map((h, i) => (
									<li key={i} style={{ paddingLeft: (Number(h.tagName.slice(1)) - 1) * 0.75 + "rem" }}>
										<a href={"#" + h.id} className="md-preview-subtle text-sm"
											aria-current={comparing && i === chapter ? "location" : undefined}
											onClick={(e) => { e.preventDefault(); h.scrollIntoView({ block: "start" }); }}>
											{h.textContent}
										</a>
									</li>
								))}
							</ul>
						</nav>
					</aside>
				)}
			</div>
			<dialog ref={confirm} aria-label="清除基线">
				<h2>清除本机基线？</h2>
				<p>将失去「{title}」当前的比较依据。下次打开时，以当时的内容重新开始。</p>
				{error && <p role="alert">{error}</p>}
				<button onClick={() => confirm.current?.close()}>取消</button>
				<button className="review-primary" disabled={busy} onClick={() => finish("clear")}>
					确认清除
				</button>
			</dialog>
		</div>
	);
}
