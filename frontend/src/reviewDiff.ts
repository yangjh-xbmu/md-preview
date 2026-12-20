import { diffArrays } from "diff";
import type * as main from "../bindings/github.com/yangjh-xbmu/md-preview/models";

type Snapshot = Pick<main.ReviewPair, "baseline" | "shown" | "token" | "baselineHeadings" | "shownHeadings">;

export type SourceRange = {
	// One-based. An empty side points at the insertion position.
	start: number;
	count: number;
	text: string;
	heading: string;
};

type Part = { kind: "equal" | "insert" | "delete"; text: string };
export type ReviewChange = {
	id: string;
	kind: "insert" | "delete" | "replace";
	before: SourceRange;
	after: SourceRange;
	parts: Part[];
};

function documentLines(source: string, headings: main.ReviewHeading[]) {
	const text = source.replace(/\r\n?/g, "\n");
	const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
	let next = 0;
	function range(start: number, end: number): SourceRange {
		while (next < headings.length && headings[next].line <= start + 1) next++;
		return {
			start: start + 1,
			count: end - start,
			text: lines.slice(start, end).join(""),
			heading: start === end ? "" : (headings[next - 1]?.title ?? ""),
		};
	}
	return { lines, range, terminated: text.endsWith("\n") };
}

// Keep numeric and Latin words together, Han characters individually,
// and retain all punctuation and whitespace. Never interpolate into HTML.
function tokens(text: string) {
	return text.match(/[\p{Script=Han}]|[\p{Script=Latin}\p{M}]+|\p{N}+|[\t ]+|[^]/gu) ?? [];
}

export function inline(before: string, after: string): Part[] {
	const whole: Part[] = [];
	if (before) whole.push({ kind: "delete", text: before });
	if (after) whole.push({ kind: "insert", text: after });
	if (!before || !after) return whole;
	const parts = diffArrays(tokens(before), tokens(after), { maxEditLength: 512 });
	return (
		parts?.map((p) => ({
			kind: p.added ? "insert" : p.removed ? "delete" : "equal",
			text: p.value.join(""),
		})) ?? whole
	);
}

// If unmatched lines on the two sides have no common value, keeping
// every equal line at its original index is already a longest alignment.
function alignedLines(a: string[], b: string[]): [number, number][] {
	const matches: [number, number][] = [];
	const removed = new Set<string>();
	for (let i = 0; i < a.length; i++) {
		if (a[i] === b[i]) matches.push([i, i]);
		else removed.add(a[i]);
	}
	if (!b.some((line, i) => line !== a[i] && removed.has(line))) return matches;
	matches.length = 0;
	// Lines absent from the other version cannot contribute to alignment.
	// Keep the original indices to recover all intervening source text.
	const candidates = (lines: string[], other: Set<string>) => {
		const indices: number[] = [];
		lines.forEach((line, i) => {
			if (other.has(line)) indices.push(i);
		});
		return indices;
	};
	const left = candidates(a, new Set(b));
	const right = candidates(b, new Set(a));
	const chunks = diffArrays(left, right, { comparator: (i, j) => a[i] === b[j], timeout: 500 });
	if (!chunks) throw new RangeError("Comparison timed out. No partial result was returned.");
	let x = 0,
		y = 0;
	for (const chunk of chunks) {
		if (chunk.added) y += chunk.count;
		else if (chunk.removed) x += chunk.count;
		else for (let i = 0; i < chunk.count; i++) matches.push([left[x++], right[y++]]);
	}
	return matches;
}

// Both layouts navigate this same ordered list. A patch context window
// would join changes separated by one or more unchanged lines.
export function buildReviewDiff(pair: Snapshot): ReviewChange[] {
	const oldDoc = documentLines(pair.baseline, pair.baselineHeadings ?? []);
	const newDoc = documentLines(pair.shown, pair.shownHeadings ?? []);
	// Compare logical lines so appending a paragraph to an unterminated
	// document doesn't mark its previous last line as replaced.
	const key = (line: string) => (line.endsWith("\n") ? line.slice(0, -1) : line);
	const a = oldDoc.lines.map(key);
	const b = newDoc.lines.map(key);
	const matches = alignedLines(a, b);
	const last = matches[matches.length - 1];
	// A newline-only change belongs to the final line.
	if (oldDoc.terminated !== newDoc.terminated && last && last[0] === a.length - 1 && last[1] === b.length - 1)
		matches.pop();
	const changes: ReviewChange[] = [];
	let oldLine = 0,
		newLine = 0;
	function change(oldEnd: number, newEnd: number) {
		if (oldLine === oldEnd && newLine === newEnd) return;
		const before = oldDoc.range(oldLine, oldEnd);
		const after = newDoc.range(newLine, newEnd);
		changes.push({
			id: oldLine + ":" + newLine,
			kind: !before.count ? "insert" : !after.count ? "delete" : "replace",
			before,
			after,
			parts: inline(before.text, after.text),
		});
	}
	for (const [oldIndex, newIndex] of matches) {
		change(oldIndex, newIndex);
		oldLine = oldIndex + 1;
		newLine = newIndex + 1;
	}
	change(a.length, b.length);
	return changes;
}
