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
import { renderDocument } from "./reviewRender";
import { renderMermaidBlocks, type PreviewTheme } from "./mermaid";
import "./review.css";

type Session = { pair: main.ReviewPair; changes: ReviewChange[] };
type Props = {
	status: main.ReviewStatus;
	theme: PreviewTheme;
	children: ReactNode;
	filePath: string;
	version: string;
	message: string;
	onPayload: (p: main.PreviewPayload) => void;
	tocVisible: boolean;
	toggleToc: () => void;
};
const kinds = { replace: "修改", insert: "新增", delete: "删除" };
function location(c: ReviewChange) {
	return c.after.heading || c.before.heading || "第 " + (c.after.count ? c.after : c.before).start + " 行";
}
function excerpt(c: ReviewChange, kind: "insert" | "delete") {
	return (
		c.parts
			.filter((p) => p.kind === kind)
			.map((p) => p.text)
			.join("…")
			.trim()
			.slice(0, 60) ||
		(kind === "insert" ? c.after : c.before).text.trim().slice(0, 60) ||
		"空白"
	);
}

export default function Review({
	status,
	theme,
	children,
	filePath,
	version,
	message,
	onPayload,
	tocVisible,
	toggleToc,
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
	const reading = useRef<HTMLDivElement>(null);
	const confirm = useRef<HTMLDialogElement>(null);
	const entry = useRef<HTMLButtonElement>(null);
	const badgeButton = useRef<HTMLButtonElement>(null);
	const opener = useRef<HTMLElement | null>(null);
	const anchors = useRef<(HTMLElement | undefined)[]>([]);
	const targets = useRef<HTMLElement[]>([]);
	const rail = useRef<HTMLElement>(null);
	const changes = session?.changes ?? [];
	const current = changes[index];
	const title = filePath.split(/[\\/]/).pop();
	const disabled = busy || !!status.error || status.cleared;
	const comparing = !!session;
	useEffect(() => {
		if (busy || comparing || !status.pending || status.error) return;
		let live = true;
		setCount(undefined);
		ReviewSources(status.epoch)
			.then(([baseline, shown]) => {
				if (live)
					setCount(
						buildReviewDiff({ baseline, shown, token: "", baselineHeadings: [], shownHeadings: [] }).length,
					);
			})
			.catch(() => {
				if (live) setCount(undefined);
			});
		return () => {
			live = false;
		};
	}, [busy, comparing, status.epoch, status.revision, status.pending, status.error, version]);

	async function run(action: () => Promise<void>) {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			await action();
		} catch (e) {
			setError(String(e));
		} finally {
			setBusy(false);
		}
	}
	async function reload() {
		const p = await LoadMarkdown();
		if (p.review?.epoch === status.epoch) onPayload(p);
	}
	function open(compare: boolean, from?: HTMLElement) {
		if (from && !session) opener.current = from;
		if (session && from) {
			setSplit(compare);
			return;
		}
		void run(async () => {
			const pair = await BeginReview(status.epoch);
			try {
				const changes = buildReviewDiff(pair);
				setSession({ pair, changes });
				setIndex(0);
				setSplit(compare);
				setSource(false);
			} catch (e) {
				setSession(undefined);
				await EndReview(pair.token);
				throw e;
			}
			if (!from || status.updated) await reload();
		});
	}
	function finish(action: "clear" | "mark" | "close") {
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
		if (!busy && !session && opener.current) {
			const button = opener.current.isConnected ? opener.current : badgeButton.current;
			opener.current = null;
			(button?.matches(":enabled") ? button : entry.current)?.focus();
		}
	}, [busy, session]);
	useEffect(() => {
		function key(e: KeyboardEvent) {
			if (!session || busy || confirm.current?.open || e.altKey || e.metaKey || e.ctrlKey || e.isComposing)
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
		setOutline(headings.length > 1 && headings[0].tagName === "H1" ? headings.slice(1) : headings);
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
		rail.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
		const reveal = () => anchor.scrollIntoView({ block: "nearest" });
		window.addEventListener("resize", reveal);
		return () => {
			delete row.dataset.active;
			delete anchor.dataset.selected;
			window.removeEventListener("resize", reveal);
		};
	}, [session, index, split, source, theme, outline]);

	const badge = status.error
		? "读取失败"
		: status.cleared
			? "基线已清除"
			: !status.pending
				? "暂无变更"
				: count === undefined
					? "审阅变更"
					: count + " 处变更";
	const paperHeader = (
		<div className="review-running">
			<b>{title}</b>
			<span>{session ? "修订" : "阅读"}</span>
		</div>
	);
	return (
		<div className="review-shell" data-reviewing={comparing} data-split={split}>
			<header className="review-toolbar">
				<div className="review-file">
					{!split && (
						<button aria-label="文档目录" aria-pressed={tocVisible} onClick={toggleToc}>
							<svg width="18" height="18" viewBox="0 0 20 20" stroke="currentColor" fill="none">
								<rect x="2" y="3" width="16" height="14" rx="2" />
								<path d="M8 3v14" />
							</svg>
						</button>
					)}
					<b title={filePath}>{title}</b>
				</div>
				<nav aria-label="审阅视图">
					<button
						ref={entry}
						aria-pressed={!session}
						disabled={busy}
						onClick={() => session && finish("close")}
					>
						阅读
					</button>
					{["修订", "对照"].map((label, i) => (
						<button
							key={label}
							aria-pressed={comparing && split === !!i}
							disabled={busy || (!session && (disabled || !status.pending))}
							onClick={(e) => open(!!i, e.currentTarget)}
						>
							{label}
						</button>
					))}
				</nav>
				<div className="review-actions">
					{session ? (
						<>
							<button
								aria-label="上一处"
								title="上一处 (K)"
								disabled={!index}
								onClick={() => setIndex(index - 1)}
							>
								⌃
							</button>
							<span>
								{current ? index + 1 : 0} / {changes.length}
							</span>
							<button
								aria-label="下一处"
								title="下一处 (J)"
								disabled={index + 1 >= changes.length}
								onClick={() => setIndex(index + 1)}
							>
								⌄
							</button>
							<button
								className="review-primary"
								disabled={disabled || !current || failed}
								onClick={() => finish("mark")}
							>
								标记已阅
							</button>
						</>
					) : (
						<button
							ref={badgeButton}
							className="review-primary"
							disabled={disabled || !status.pending}
							onClick={(e) => open(false, e.currentTarget)}
						>
							{badge}
						</button>
					)}
				</div>
			</header>
			{error && (
				<div className="review-warning" role="alert">
					{error}
				</div>
			)}
			{session && status.updated && (
				<div role="status" className="review-update">
					<span>有新版本</span> · 仅确认展示版本{" "}
					<button disabled={disabled} onClick={() => open(split)}>
						查看最新变化
					</button>
				</div>
			)}
			{split && (
				<div className="review-headings">
					<b>上次已阅</b>
					<b>{status.updated ? "展示版本" : "当前版本"}</b>
				</div>
			)}
			<div className="review-workspace">
				{!split && tocVisible && outline.length > 0 && (
					<aside className="review-outline">
						<h2>文档目录</h2>
						{outline.map((h, i) => {
							const n = changes.filter((c) => location(c) === h.textContent).length;
							return (
								<button
									key={i}
									aria-current={chapter === i}
									onClick={() => {
										h.scrollIntoView({ block: "start" });
										setChapter(i);
									}}
								>
									<small>{String(i + 1).padStart(2, "0")}</small>
									<span>{h.textContent}</span>
									{n > 0 && <b>{n}</b>}
								</button>
							);
						})}
					</aside>
				)}
				<div
					className="review-scroll"
					hidden={comparing}
					onScroll={(e) =>
						setChapter(
							Math.max(
								0,
								outline.findLastIndex(
									(h) => h.getBoundingClientRect().top <= e.currentTarget.getBoundingClientRect().top + 110,
								),
							),
						)
					}
				>
					<article className="review-paper" ref={reading}>
						{paperHeader}
						{children}
					</article>
				</div>
				{session && (
					<div className="review-scroll" key={session.pair.token}>
						<article className={split ? "review-spread" : "review-paper"}>
							{!split && paperHeader}
							{!current && <p>暂无待审变化</p>}
							<div className={"markdown-body theme-" + theme} ref={content} />
						</article>
					</div>
				)}
				{session && !split && (
					<aside ref={rail} className="review-rail">
						<h2>
							变更记录 <span>{changes.length} 处</span>
						</h2>
						{changes.map((c, i) => (
							<button key={c.id} aria-current={index === i} onClick={() => setIndex(i)}>
								<small>
									{String(i + 1).padStart(2, "0")}　{location(c)} · {kinds[c.kind]}
								</small>
								<span>
									{c.before.count > 0 && <del>{excerpt(c, "delete")}</del>}
									{c.kind === "replace" && " → "}
									{c.after.count > 0 && <ins>{excerpt(c, "insert")}</ins>}
								</span>
							</button>
						))}
					</aside>
				)}
			</div>
			<footer>
				<span role="status">
					{current
						? kinds[current.kind] +
							" · " +
							location(current) +
							" · " +
							(current.before.count ? "原文 L" + current.before.start + " " : "") +
							(current.after.count ? "新版 L" + current.after.start : "") +
							" · 第 " +
							(index + 1) +
							" 处，共 " +
							changes.length +
							" 处"
						: session
							? "暂无待审变化"
							: message
								? badge + " · " + message
								: badge}
				</span>
				{session && (
					<>
						{["排版", "源码"].map((label, i) => (
							<button key={label} aria-pressed={source === !!i} onClick={() => setSource(!!i)}>
								{label}
							</button>
						))}
					</>
				)}
				{status.revision && !status.cleared && (
					<button disabled={busy} onClick={() => confirm.current?.showModal()}>
						清除基线
					</button>
				)}
			</footer>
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
