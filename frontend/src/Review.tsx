import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BeginReview, EndReview } from "../wailsjs/go/main/App";
import type { main } from "../wailsjs/go/models";
import { buildReviewDiff, type ReviewChange } from "./reviewDiff";
import { renderChange } from "./reviewRender";
import { renderMermaidBlocks, type PreviewTheme } from "./mermaid";
import "./review.css";

type Session = { pair: main.ReviewPair; changes: ReviewChange[] };
type Props = { status: main.ReviewStatus; theme: PreviewTheme };

export default function Review({ status, theme }: Props) {
	const [session, setSession] = useState<Session>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const alive = useRef(true);
	useEffect(() => {
		alive.current = true;
		return () => {
			alive.current = false;
		};
	}, []);
	async function open() {
		setBusy(true);
		setError("");
		let pair;
		try {
			pair = await BeginReview(status.epoch);
			if (!alive.current) return;
			const changes = buildReviewDiff(pair);
			setSession({ pair, changes });
		} catch (e) {
			if (pair) await EndReview(pair.token).catch(() => {});
			setError(String(e));
		} finally {
			setBusy(false);
		}
	}
	async function close() {
		if (!session) return;
		setSession(undefined);
		try {
			await EndReview(session.pair.token);
		} catch (e) {
			setError(String(e));
		}
	}
	return (
		<>
			<button
				type="button"
				className="review-entry"
				onClick={open}
				disabled={busy || !!status.error || status.cleared || !status.pending}
			>
				{busy ? "正在比较…" : status.pending ? "审阅变更" : "暂无变更"}
			</button>
			{error && <p role="alert">{error}</p>}
			{session && <ReviewDialog session={session} status={status} theme={theme} close={close} />}
		</>
	);
}

function ReviewDialog({ session, status, theme, close }: Props & { session: Session; close: () => void }) {
	const [index, setIndex] = useState(0);
	const [split, setSplit] = useState(false);
	const [source, setSource] = useState(false);
	const dialog = useRef<HTMLDialogElement>(null);
	const content = useRef<HTMLDivElement>(null);
	const { pair, changes } = session;
	const selected = changes[index];
	useLayoutEffect(() => {
		const node = dialog.current!;
		node.showModal();
		return () => node.close();
	}, []);
	useLayoutEffect(() => {
		const node = content.current;
		if (!selected || !node) return;
		try {
			node.replaceChildren(renderChange(pair, selected, split, source));
		} catch {
			node.textContent = "此处排版失败，请切换到源码核查。";
			return;
		}
		node.scrollTop = 0;
		if (!source) void renderMermaidBlocks(node, theme, true);
	}, [pair, selected, split, source, theme]);
	const label = selected && { replace: "修改", insert: "新增", delete: "删除" }[selected.kind];
	return (
		<dialog
			ref={dialog}
			className="review-dialog"
			aria-label="审阅变更"
			onCancel={(e) => {
				e.preventDefault();
				close();
			}}
		>
			<header>
				<b>审阅变更</b>
				<div className="review-options">
					<button aria-pressed={!split} onClick={() => setSplit(false)}>
						行内修订
					</button>
					<button aria-pressed={split} onClick={() => setSplit(true)}>
						左右对照
					</button>
				</div>
				<div className="review-options">
					<button aria-pressed={!source} onClick={() => setSource(false)}>
						排版
					</button>
					<button aria-pressed={source} onClick={() => setSource(true)}>
						源码
					</button>
				</div>
				<button className="review-close" onClick={close}>
					返回阅读
				</button>
			</header>
			{selected ? (
				<>
					<div className="review-location" aria-live="polite">
						<strong>{label}</strong>
						<b>{selected.after.heading || selected.before.heading || "文档"}</b>
						<span>
							{selected.before.count ? `原文 L${selected.before.start}` : ""}{" "}
							{selected.after.count ? `新版 L${selected.after.start}` : ""}
						</span>
						{status.updated && <strong>有新版本</strong>}
						{status.error && <span role="alert">{status.error}</span>}
					</div>
					<div className={`review-scroll markdown-body theme-${theme}`} ref={content} />
					<footer>
						<span className="review-key">
							<del className="review-edit">删除</del>
							<ins className="review-edit">新增</ins>
						</span>
						<button onClick={() => setIndex(index - 1)} disabled={index === 0}>
							上一处
						</button>
						<span aria-live="polite">
							{index + 1} / {changes.length}
						</span>
						<button onClick={() => setIndex(index + 1)} disabled={index === changes.length - 1}>
							下一处
						</button>
					</footer>
				</>
			) : (
				<p className="review-location">暂无待审变化</p>
			)}
		</dialog>
	);
}
