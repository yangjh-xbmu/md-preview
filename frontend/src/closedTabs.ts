export type ClosedTab = {
	filePath: string;
	scrollY: number;
};

const maxClosedTabs = 10;

function normalizeScrollY(scrollY: number): number {
	return Number.isFinite(scrollY) ? Math.max(0, scrollY) : 0;
}

export function rememberClosed(history: readonly ClosedTab[], entry: ClosedTab): ClosedTab[] {
	if (!entry.filePath.trim()) {
		return history.slice();
	}
	const next: ClosedTab = {
		filePath: entry.filePath,
		scrollY: normalizeScrollY(entry.scrollY),
	};
	const result: ClosedTab[] = [next];
	const seen = new Set<string>([next.filePath]);
	for (const item of history) {
		if (!item.filePath.trim() || seen.has(item.filePath)) continue;
		seen.add(item.filePath);
		result.push(item);
		if (result.length >= maxClosedTabs) break;
	}
	return result;
}

export function takeClosed(
	history: readonly ClosedTab[],
	filePath?: string,
): { entry: ClosedTab | null; remaining: ClosedTab[] } {
	if (history.length === 0) {
		return { entry: null, remaining: [] };
	}
	if (filePath === undefined) {
		return {
			entry: history[0],
			remaining: history.slice(1),
		};
	}
	const index = history.findIndex((item) => item.filePath === filePath);
	if (index === -1) {
		return {
			entry: null,
			remaining: history.slice(),
		};
	}
	return {
		entry: history[index],
		remaining: [...history.slice(0, index), ...history.slice(index + 1)],
	};
}
