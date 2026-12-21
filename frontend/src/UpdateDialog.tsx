import { useEffect, useRef, useState } from "react";
import type { UpdateStatus } from "../bindings/github.com/yangjh-xbmu/md-preview/models";
import icon from "./assets/images/appicon.png";
import "./update.css";

export type Resume = { mode: string; index: number; source: boolean; scroll: number; version: string; revision?: string };

type Props = {
	status: UpdateStatus;
	auto: boolean;
	onAuto: () => Promise<void>;
	onClose: () => void;
	onDefer: (skip: boolean) => Promise<void>;
	onInstall: () => Promise<void>;
	onRetry: () => Promise<void>;
};

export default function UpdateDialog({status, auto, onAuto, onClose, onDefer, onInstall, onRetry}: Props) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);
	useEffect(() => {
		const node = dialog.current!;
		node.showModal();
		node.querySelector<HTMLHeadingElement>("h2")?.focus();
		return () => node.close();
	}, []);
	const ready = status.state === "ready";
	const available = status.state === "available";
	const installing = status.state === "installing";
	const downloading = status.state === "downloading";
	const failed = status.state === "failed";
	async function act(action: () => Promise<void>) {
		setError("");
		setPending(true);
		try { await action(); } catch (e) { setError(String(e)); } finally { setPending(false); }
	}
	const dismiss = () => {
		if (installing || pending) return;
		if (ready) void act(() => onDefer(false));
		else onClose();
	};
	return (
		<dialog className="update-dialog" ref={dialog} aria-labelledby="update-title"
			onCancel={e => { e.preventDefault(); dismiss(); }}>
			<header>
				<img src={icon} alt="" width="56" height="56" />
				<div>
					<h2 id="update-title" tabIndex={-1}>{ready || available ? "md-preview 有新版本" : "md-preview 软件更新"}</h2>
					<p role="status">{ready ? `${status.currentVersion}  →  ${status.latestVersion}` : status.message}</p>
				</div>
			</header>
			{downloading && <progress aria-label="下载进度" value={status.progress} max={100} />}
			{(ready || available) && <>
				<section>
					<h3>本次更新</h3>
					<div tabIndex={0}>{status.notes || "此版本暂无更新说明。"}</div>
				</section>
				{ready && <label><input type="checkbox" checked={auto} disabled={pending} onChange={() => void act(onAuto)} />自动下载并在退出时安装</label>}
			</>}
			{error && <p role="alert">{error}</p>}
			<footer>
				{ready && <button className="skip" disabled={pending} onClick={() => void act(() => onDefer(true))}>跳过此版本</button>}
				{!installing && <button disabled={pending} onClick={dismiss}>{ready ? "稍后提醒" : downloading ? "后台下载" : "关闭"}</button>}
				{ready && <button className="primary" disabled={pending} onClick={() => void act(onInstall)}>立即安装</button>}
				{failed && <button className="primary" disabled={pending} onClick={() => void act(onRetry)}>重试</button>}
			</footer>
		</dialog>
	);
}
