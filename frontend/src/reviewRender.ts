import { diffLines } from "diff";
import type * as main from "../bindings/github.com/yangjh-xbmu/md-preview/models";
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

function side(blocks: main.ReviewBlock[], range: SourceRange, source: string[]) {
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
			root.append(element("pre", source.slice(block.start - 1, block.end).join("\n")));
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

// A contiguous change stays one navigation step. In reading mode give each
// aligned list item its own marker, including items with continuation lines.
function itemRanges(block: main.ReviewBlock, range: SourceRange): SourceRange[] {
	const end = range.start + range.count;
	if (!block.items || range.start < block.start || end > block.end + 1) return [];
	const starts = [range.start, ...block.items.filter(line => line > range.start && line < end)];
	const lines = range.text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
	return starts.map((start, i) => {
		const stop = starts[i + 1] ?? end;
		const text = lines.slice(start - range.start, stop - range.start).join("");
		return { ...range, start, count: stop - start, text };
	});
}

function readingEdits(pair: main.ReviewPair, edit: ReviewChange, block?: main.ReviewBlock) {
	if (!block?.items || edit.kind !== "replace" || (edit.before.count === 1 && edit.after.count === 1))
		return [edit];
	const old = pair.baselineBlocks?.find(b => b.start <= edit.before.start && edit.before.start <= b.end);
	const before = old ? itemRanges(old, edit.before) : [];
	const after = itemRanges(block, edit.after);
	// If item counts differ, show the entire source change instead of pairing
	// unrelated items or dropping the tail of the change.
	if (!before.length || before.length !== after.length) return [];
	return after.map((range, i) => ({
		...edit, before: before[i], after: range, parts: inline(before[i].text, range.text),
	}));
}

// Only replace text in a matching, ordinary block. Keep interactive resources,
// diagrams and complex structural edits intact, with the source diff alongside.
function expandMarker(target: HTMLElement, pair: main.ReviewPair, edits: ReviewChange[]) {
	const change = edits[0];
	const simple = target.matches("p,li,h1,h2,h3,h4,h5,h6")
		&& !target.querySelector("a,img,button,input,svg,math,.katex,pre,ul,ol");
	if (edits.length === 1 && simple && change.kind === "insert" && change.after.text.trim() === target.textContent) {
		const added = element("ins", undefined, "review-edit");
		added.append(...target.childNodes);
		target.append(added);
		return () => added.replaceWith(...added.childNodes);
	}
	if (edits.length === 1 && simple && change.kind === "replace") {
		const block = pair.baselineBlocks?.find(b => b.start <= change.before.start && b.end >= change.before.start);
		if (block && change.before.start + change.before.count <= block.end + 1) {
			const old = fragment(block.html).firstElementChild;
			const item = block.items?.findLastIndex(start => start <= change.before.start);
			const before = item === undefined ? old : old?.children[item];
			const after = target.cloneNode(true) as HTMLElement;
			after.removeAttribute("id");
			if (before && sameStructure(before, after) && !before.isEqualNode(after)) {
				highlight(before, after, false);
				const original = Array.from(target.childNodes);
				target.replaceChildren(...after.childNodes);
				return () => target.replaceChildren(...original);
			}
		}
	}
	const detail = element("div", undefined, "review-detail");
	for (const edit of edits) {
		const line = element("div");
		for (const part of edit.parts) {
			if (part.kind === "equal") line.append(part.text);
			else line.append(element(part.kind === "delete" ? "del" : "ins", part.text, "review-edit"));
		}
		detail.append(line);
	}
	target.after(detail);
	return () => detail.remove();
}

export function mountReadingMarkers(body: HTMLElement, gutter: HTMLElement, pair: main.ReviewPair, edits: ReviewChange[]) {
	const blocks = (pair.shownBlocks ?? []).filter(b => b.html.trim() || b.error);
	const nodes = Array.from(body.children) as HTMLElement[];
	const grouped = new Map<HTMLElement, ReviewChange[]>();
	let i = 0;
	for (const edit of edits) {
		const line = edit.after.start;
		while (i < blocks.length && blocks[i].end < line) i++;
		const node = nodes[i] ?? nodes.at(-1) ?? body;
		const items = blocks[i]?.items;
		const parts = readingEdits(pair, edit, blocks[i]);
		for (const part of parts.length ? parts : [edit]) {
			const item = parts.length && items ? items.findLastIndex(start => start <= part.after.start) : -1;
			const target = item >= 0 && node.matches("ol,ul")
				? (node.children.item(item) as HTMLElement | null) ?? node : node;
			const group = grouped.get(target) ?? [];
			group.push(part);
			grouped.set(target, group);
		}
	}

	const markers = Array.from(grouped, ([target, changes], index) => {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "review-marker";
		let collapse: (() => void) | undefined;
		function label() {
			button.title = collapse ? "收起此处修订" : "查看此处修订";
			button.setAttribute("aria-label", button.title + " " + (index + 1));
			button.setAttribute("aria-expanded", String(!!collapse));
		}
		label();
		button.onclick = () => {
			if (collapse) {
				collapse();
				collapse = undefined;
			} else collapse = expandMarker(target, pair, changes);
			label();
		};
		gutter.append(button);
		return { target, button, close: () => collapse?.() };
	});
	// Measure against the paper, so nested lists keep the same left edge.
	const observer = new ResizeObserver(() => {
		const origin = gutter.getBoundingClientRect();
		const left = body.getBoundingClientRect().left - origin.left;
		const boxes = markers.map(m => m.target.getBoundingClientRect());
		markers.forEach(({ button }, i) => {
			button.style.left = left - 20 + "px";
			button.style.top = boxes[i].top - origin.top + "px";
			button.style.height = Math.max(16, boxes[i].height) + "px";
		});
	});
	observer.observe(body);
	observer.observe(gutter);
	for (const { target } of markers) observer.observe(target);
	return () => {
		observer.disconnect();
		for (const marker of markers) marker.close();
		gutter.replaceChildren();
	};
}

function pane(label: string, content: HTMLElement, cls: string) {
	const section = element("section", undefined, "review-pane " + cls);
	section.append(element("div", label, "review-label"), content);
	return section;
}

function renderChange(
	pair: main.ReviewPair,
	change: ReviewChange,
	split: boolean,
	source: boolean,
	old: string[],
	latest: string[],
) {
	const result = element("div", undefined, "review-result");
	const before = source ? element("pre", change.before.text) : side(pair.baselineBlocks ?? [], change.before, old);
	const after = source ? element("pre", change.after.text) : side(pair.shownBlocks ?? [], change.after, latest);
	// An added or removed row still belongs to a table on the other side.
	if (!source && change.kind !== "replace") {
		const insert = change.kind === "insert";
		const existing = insert ? after : before;
		const missing = insert ? before : after;
		const line = insert ? change.before.start : change.after.start;
		const blocks = (insert ? pair.baselineBlocks : pair.shownBlocks) ?? [];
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

// Only lists and ordinary code can be sliced safely. Project the enclosing
// paragraph/table boundaries onto both documents through unchanged lines.
function groups(pair: main.ReviewPair, changes: ReviewChange[], source: boolean) {
	const result: { first: number; last: number; lead: number; tail: number }[] = [];
	for (const [i, c] of changes.entries()) {
		let lead = 0,
			tail = 0;
		function include(blocks: main.ReviewBlock[], r: SourceRange) {
			function cover(start: number, end: number) {
				if (end < r.start || start >= r.start + r.count) return;
				lead = Math.max(lead, r.start - start);
				tail = Math.max(tail, end + 1 - r.start - r.count);
			}
			for (const b of blocks) {
				if (b.end < r.start || b.start >= r.start + r.count) continue;
				if (b.html.startsWith("<pre><code") && !b.html.includes("language-mermaid")) continue;
				const items = b.items;
				if (items) items.forEach((start, i) => cover(start, (items[i + 1] ?? b.end + 1) - 1));
				else cover(b.start, b.end);
			}
		}
		if (!source) {
			include(pair.baselineBlocks ?? [], c.before);
			include(pair.shownBlocks ?? [], c.after);
		}
		const prev = result.at(-1);
		if (prev) {
			const last = changes[prev.last].after;
			const gap = c.after.start - last.start - last.count;
			if (prev.tail + lead > gap) {
				prev.last = i;
				prev.tail = tail;
				continue;
			}
		}
		result.push({ first: i, last: i, lead, tail });
	}
	return result;
}

// Unchanged lines between edits stay aligned in a single scrolling grid.
// Tables, quotes and paragraphs already appear whole in the changed row.
function context(blocks: main.ReviewBlock[], lines: string[], start: number, end: number, source: boolean) {
	const rows: { line: number; node: HTMLElement }[] = [];
	if (end <= start) return rows;
	if (source) {
		rows.push({ line: start, node: element("pre", lines.slice(start - 1, end - 1).join("\n")) });
		return rows;
	}
	for (const b of blocks) {
		if (b.end < start || b.start >= end) continue;
		const line = Math.max(start, b.start);
		const stop = Math.min(end, b.end + 1);
		const partial = line !== b.start || stop !== b.end + 1;
		if (partial && !b.items) {
			if (!b.html.startsWith("<pre><code") || b.html.includes("language-mermaid")) continue;
			const code = fragment(b.html).querySelector("code");
			if (!code) continue;
			const offset = lines[b.start - 1]?.match(/^ {0,3}(`{3,}|~{3,})/) ? 1 : 0;
			const text = code.textContent
				?.split("\n")
				.slice(Math.max(0, line - b.start - offset), stop - b.start - offset)
				.join("\n");
			if (text) rows.push({ line, node: element("pre", text) });
			continue;
		}
		const text = lines.slice(line - 1, stop - 1).join("\n");
		const node = side([b], { start: line, count: stop - line, text, heading: "" }, lines);
		rows.push({ line, node });
	}
	return rows;
}

export function renderDocument(
	pair: main.ReviewPair,
	changes: ReviewChange[],
	split: boolean,
	source: boolean,
) {
	const dom = document.createDocumentFragment();
	const old = pair.baseline.split("\n"),
		latest = pair.shown.split("\n");
	let left = 1,
		right = 1;
	const targets: HTMLElement[] = [];
	function gap(endLeft: number, endRight: number) {
		const next = context(pair.shownBlocks ?? [], latest, right, endRight, source);
		const prev = split ? context(pair.baselineBlocks ?? [], old, left, endLeft, source) : [];
		for (let i = 0; i < Math.max(prev.length, next.length); i++) {
			if (!split) {
				dom.append(next[i].node);
				continue;
			}
			const row = element("div", undefined, "review-columns");
			for (const item of [prev[i], next[i]]) {
				const cell = element("div", undefined, "review-pane");
				if (item) {
					cell.dataset.line = String(item.line);
					cell.append(item.node);
				}
				row.append(cell);
			}
			dom.append(row);
		}
	}
	const anchors: (HTMLElement | undefined)[] = [];
	for (const { first, last, lead, tail } of groups(pair, changes, source)) {
		const change = changes[first];
		function range(key: "before" | "after", lines: string[]) {
			const begin = change[key],
				end = changes[last][key];
			if (first === last && !lead && !tail) return begin;
			const start = begin.start - lead;
			const count = end.start + end.count + tail - start;
			return { ...begin, start, count, text: lines.slice(start - 1, start - 1 + count).join("\n") };
		}
		const before = range("before", old),
			after = range("after", latest);
		gap(before.start, after.start);
		const row = renderChange(
			pair,
			{ ...change, before, after, kind: before.count && after.count ? "replace" : change.kind },
			split,
			source,
			old,
			latest,
		);
		for (const [cls, r] of [
			["before", before],
			["after", after],
		] as const) {
			const pane = row.querySelector<HTMLElement>(".is-" + cls);
			if (pane && r.count) pane.dataset.line = String(r.start);
		}
		dom.append(row);
		for (let i = first; i <= last; i++) {
			targets.push(row);
			if (first === last) continue;
			const c = changes[i];
			const marks = row.querySelectorAll<HTMLElement>(c.after.count ? "ins.review-edit" : "del.review-edit");
			const line = c.after.count ? c.after.start - after.start : c.before.start - before.start;
			// Never attribute a later visible edit to a source-only change.
			const anchor = Array.from(marks).find((mark) => {
				const range = document.createRange();
				range.selectNodeContents(mark.closest(".review-content")!);
				range.setEndBefore(mark);
				const offset = range.toString().split("\n").length - 1;
				return offset >= line && offset < line + (c.after.count || c.before.count);
			});
			if (anchor) anchors[i] = anchor;
			else {
				const warning = element(
					"p",
					"第 " + (c.after.count ? c.after.start : c.before.start) + " 行变化请切换到源码核查。",
					"review-warning",
				);
				row.append(warning);
				anchors[i] = warning;
			}
		}
		left = before.start + before.count;
		right = after.start + after.count;
	}
	gap(old.length + 1, latest.length + 1);
	return { dom, targets, anchors };
}
