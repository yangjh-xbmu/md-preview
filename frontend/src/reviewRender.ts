import { diffLines } from "diff";
import type { main } from "../wailsjs/go/models";
import { inline, type ReviewChange, type SourceRange } from "./reviewDiff";

function element(tag: string, text?: string, cls?: string) {
	const node = document.createElement(tag);
	if (text !== undefined) node.textContent = text;
	if (cls) node.className = cls;
	return node;
}

// Parse sanitized Goldmark output off-document. Strip resource and navigation
// capabilities before adopting any node into the live preview.
function fragment(html: string) {
	const template = document.createElement("template");
	template.innerHTML = html;
	const dom = template.content;
	dom
		.querySelectorAll("img")
		.forEach((img) => img.replaceWith(element("span", "图片 · " + (img.alt || "查看源码"))));
	dom.querySelectorAll("a").forEach((a) => a.replaceWith(...a.childNodes));
	dom.querySelectorAll("input").forEach((input) => (input.disabled = true));
	for (const el of dom.querySelectorAll("*")) {
		for (const attr of ["href", "src", "srcset", "id", "xlink:href"]) el.removeAttribute(attr);
	}
	return dom;
}

function side(blocks: main.ReviewBlock[], range: SourceRange, source: string) {
	const root = element("div", undefined, "review-content");
	if (!range.count) return root;
	const selected = blocks.filter((b) => b.end >= range.start && b.start < range.start + range.count);
	if (!selected.length) root.append(element("pre", range.text));
	for (const block of selected) {
		if (block.error) {
			const warning = element("p", block.error + "，以下为原文", "review-warning");
			warning.setAttribute("role", "alert");
			root.append(warning);
		}
		if (!block.html.trim()) {
			root.append(
				element(
					"pre",
					source
						.split("\n")
						.slice(block.start - 1, block.end)
						.join("\n"),
				),
			);
			continue;
		}
		const dom = fragment(block.html);
		const items = block.items;
		if (items) {
			const list = dom.querySelector("ol,ul");
			if (list)
				Array.from(list.children).forEach((li, i) => {
					const end = items[i + 1] ?? block.end + 1;
					if (end <= range.start || items[i] >= range.start + range.count) li.remove();
					else if (list instanceof HTMLOListElement && li instanceof HTMLLIElement) li.value = list.start + i;
				});
		}
		// Only a top-level code block owns this line range. Descendant code
		// inside a quote or list can belong to an unrelated paragraph.
		const top = dom.firstElementChild;
		if (top?.tagName === "PRE" && range.start > block.start && range.start + range.count <= block.end) {
			const code = top.querySelector("code:not(.language-mermaid)");
			if (code && code.textContent?.includes(range.text)) code.textContent = range.text;
		}
		root.append(dom);
	}
	return root;
}

// Reordered row/column keys cannot safely be compared by position.
function alignedTable(before: HTMLElement, after: HTMLElement) {
	for (const selector of ["th", "td:first-child"]) {
		const keys = Array.from(before.querySelectorAll(selector), (cell) => cell.textContent);
		const known = new Set(keys);
		const next = Array.from(after.querySelectorAll(selector), (cell) => cell.textContent);
		if (next.some((value, index) => value !== keys[index] && known.has(value))) return false;
	}
	return true;
}

function sameStructure(a: Node, b: Node): boolean {
	if (a.nodeName !== b.nodeName || a.childNodes.length !== b.childNodes.length) return false;
	if (a instanceof Element && b instanceof Element && !a.cloneNode(false).isEqualNode(b.cloneNode(false)))
		return false;
	return Array.from(a.childNodes).every((n, i) => sameStructure(n, b.childNodes[i]));
}

function markText(a: Text, b: Text, split: boolean) {
	const code = !!a.parentElement?.closest("pre");
	const parts = code
		? (diffLines(a.data, b.data, { maxEditLength: 512 })?.map((c) => ({
				kind: c.added ? "insert" : c.removed ? "delete" : "equal",
				text: c.value,
			})) ?? [
				{ kind: "delete", text: a.data },
				{ kind: "insert", text: b.data },
			])
		: inline(a.data, b.data);
	const old = document.createDocumentFragment(),
		latest = document.createDocumentFragment();
	for (const part of parts) {
		if (part.kind === "equal") {
			old.append(part.text);
			latest.append(part.text);
		}
		if (part.kind === "delete") (split ? old : latest).append(element("del", part.text, "review-edit"));
		if (part.kind === "insert") latest.append(element("ins", part.text, "review-edit"));
	}
	a.replaceWith(old);
	b.replaceWith(latest);
}

function highlight(a: Node, b: Node, split: boolean) {
	if (a.isEqualNode(b)) return;
	if (a instanceof Text && b instanceof Text) {
		markText(a, b, split);
		return;
	}
	const children = Array.from(b.childNodes);
	Array.from(a.childNodes).forEach((node, index) => highlight(node, children[index], split));
}

function pane(label: string, content: HTMLElement, cls: string) {
	const section = element("section", undefined, "review-pane " + cls);
	section.append(element("div", label, "review-label"), content);
	return section;
}

export function renderChange(pair: main.ReviewPair, change: ReviewChange, split: boolean, source: boolean) {
	const result = element("div", undefined, "review-result");
	const before = source
		? element("pre", change.before.text)
		: side(pair.baselineBlocks, change.before, pair.baseline);
	const after = source ? element("pre", change.after.text) : side(pair.shownBlocks, change.after, pair.shown);
	// An added or removed row still belongs to a table on the other side.
	if (!source && change.kind !== "replace") {
		const insert = change.kind === "insert";
		const existing = insert ? after : before;
		const missing = insert ? before : after;
		const line = insert ? change.before.start : change.after.start;
		const blocks = insert ? pair.baselineBlocks : pair.shownBlocks;
		if (existing.querySelector("table")) {
			const table = blocks.find((b) => b.start < line && b.end + 1 >= line && b.html.startsWith("<table"));
			if (table) missing.append(fragment(table.html));
		}
	}
	let combine = false;
	if (!source && before.hasChildNodes() && after.hasChildNodes()) {
		const special = ".katex,math,svg,.language-mermaid,.review-warning";
		const table = before.querySelector("table") || after.querySelector("table");
		const stable = sameStructure(before, after) && (!table || alignedTable(before, after));
		if (before.isEqualNode(after)) {
			result.append(element("p", "排版相同，原文有变化。切换到源码可核对链接目标或标记。", "review-warning"));
			combine = true;
		} else if (table && !stable) {
			result.append(element("p", "表格结构或行序有变化，请对照完整表格并核查源码。", "review-warning"));
		} else if (stable && !before.querySelector(special) && !after.querySelector(special)) {
			highlight(before, after, split);
			combine = true;
		}
	}
	const body = element("div", undefined, split ? "review-columns" : "review-stack");
	if (!split && combine) body.append(after);
	else {
		if (split || before.hasChildNodes()) body.append(pane("原文", before, "is-before"));
		if (split || after.hasChildNodes()) body.append(pane("新版", after, "is-after"));
	}
	result.append(body);
	return result;
}
