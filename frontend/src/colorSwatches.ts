// Match across Prism tokens, then insert empty markers at the original text offsets.
const candidates = /(?:https?:\/\/|www\.|url\()[^\s"')]+|#[\da-f]{3,8}(?![\w-])|\b(?:rgba?|hsla?)\([\d.,%+\-\/\sadegturn]+\)|\b[a-z]{3,20}\b/gi;
const colorKey = /(?:\b(?:[\w-]*color|background|fill|stroke|accent|primary|secondary|palette)|颜色|主色|配色)["']?\s*[:：=]\s*["']?$/i;
const globals = /^(?:inherit|initial|unset|revert|currentcolor)$/i;
const colorLabel = /(?:色|透明|\b(?:black|white|gr[ae]y|transparent|color))\s*[:：=]?\s*$/i;
const numberLabel = /(?:\b(?:issue|pr|ticket)|编号|工单)\s*[:：]?\s*$/i;

export function isColorValue(value: string): boolean {
	return !globals.test(value) && value.match(candidates)?.[0] === value && CSS.supports("color", value);
}

function decorate(nodes: Text[], container: Element) {
	const text = nodes.map(node => node.data).join("");
	const code = container.matches("code");
	const standalone = container.matches("code, td, th") ? text.trim() : "";
	let index = 0;
	let start = 0;
	for (const match of text.matchAll(candidates)) {
		const value = match[0];
		const offset = match.index!;
		if (offset && /[\w/#.%-]/.test(text[offset - 1])) continue;
		if (/^(?:https?:|www\.|url\()/i.test(value)) continue;

		while (offset >= start + nodes[index].length) start += nodes[index++].length;
		const node = nodes[index];
		if (node.parentElement?.closest(".token.selector, .token.url, .token.comment")) continue;

		const before = text.slice(Math.max(0, offset - 80), offset);
		if (/\b(?:href|src|url|link)["']?\s*[:=]\s*["']?$/i.test(before)) continue;
		if (/^[a-z]+$/i.test(value)) {
			if (globals.test(value) || /[\w-]/.test(text[offset + value.length] || "")) continue;
			const declaration = code && /(?:^|[;{"'\s])(?:[\w-]*color|background|border|outline|box-shadow|text-shadow|fill|stroke)\s*:[^;{}]*$/i.test(before);
			if (standalone !== value && !colorKey.test(before) && !declaration) continue;
		}
		if (/^#\d+$/.test(value)) {
			if (numberLabel.test(before)) continue;
			if (value.length < 7 && !code && standalone !== value && !colorKey.test(before) && !colorLabel.test(before)) continue;
		}
		if (!CSS.supports("color", value)) continue;

		const marker = document.createElement("span");
		marker.className = "md-swatch";
		marker.setAttribute("aria-hidden", "true");
		marker.style.setProperty("--swatch", value);
		const tail = offset === start ? node : node.splitText(offset - start);
		tail.before(marker);
		nodes[index] = tail;
		start = offset;
	}
}

export function addColorSwatches(root: HTMLElement) {
	const previous = root.querySelectorAll(".md-swatch");
	if (previous.length) {
		previous.forEach(marker => marker.remove());
		root.normalize();
	}
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const groups: { container: Element; nodes: Text[] }[] = [];
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const parent = node.parentElement!;
		if (parent.closest("a, button, svg, math, .katex, .md-mermaid, .language-mermaid, .line-numbers-rows")) continue;
		const code = parent.closest("code");
		const last = groups[groups.length - 1];
		if (code && last?.container === code) {
			last.nodes.push(node as Text);
		} else {
			groups.push({ container: code || parent, nodes: [node as Text] });
		}
	}
	for (const { nodes, container } of groups) decorate(nodes, container);
}
