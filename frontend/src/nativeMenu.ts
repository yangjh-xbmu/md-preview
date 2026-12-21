import { useLayoutEffect, useRef } from "react";
import { Events } from "/wails/runtime.js";

type Command = { label?: string; hidden?: boolean; run: () => void; enabled?: boolean; checked?: boolean };
let revision = Date.now();

export function useNativeMenu(group: "app" | "review", commands: Record<string, Command>) {
	const current = useRef(commands);
	useLayoutEffect(() => { current.current = commands; });
	function dispatch(id: string) {
		const command = current.current[id];
		if (!command?.run || command.enabled === false) return;
		const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
		if (dialog) {
			// Native Escape can reach the menu before the WebView.
			if (id === "阅读" && dialog.dispatchEvent(new Event("cancel", {cancelable:true}))) dialog.close();
			return;
		}
		command.run();
	}
	const items = Object.fromEntries(Object.entries(commands).map(([id, { enabled = true, checked = false, label, hidden }]) =>
		[id, { enabled, checked, label, hidden }]));
	const state = JSON.stringify(items);
	useLayoutEffect(() => {
		const publish = () => void Events.Emit("menu-state", JSON.stringify({ group, revision: ++revision, items }));
		const off = Events.On("menu-command", event => {
			const command = current.current[String(event.data)];
			if (!command?.run || command.enabled === false) return;
			dispatch(String(event.data));
			publish();
		});
		publish();
		return off;
	}, [group, state]);
	return dispatch;
}
