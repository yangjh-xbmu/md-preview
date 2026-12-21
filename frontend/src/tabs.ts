export type DocumentTab = {
	id: string;
	filePath: string;
	history: string[];
	historyIndex: number;
	scrollPositions: number[];
	scrollY: number;
	title: string;
};

export type TabsState = {
	tabs: DocumentTab[];
	activeId: string | null;
	nextId: number;
};

export const initialTabsState: TabsState = {
	tabs: [],
	activeId: null,
	nextId: 1,
};

export function splitPathSegments(filePath: string): string[] {
	return filePath.split(/[\\/]+/).filter(Boolean);
}

export function fileBaseName(filePath: string): string {
	const parts = splitPathSegments(filePath);
	return parts[parts.length - 1] || filePath;
}

export function tabDisplayLabels(tabs: Pick<DocumentTab, "id" | "filePath">[]): Map<string, string> {
	const byBase = new Map<string, Pick<DocumentTab, "id" | "filePath">[]>();
	for (const tab of tabs) {
		const base = fileBaseName(tab.filePath);
		const list = byBase.get(base) || [];
		list.push(tab);
		byBase.set(base, list);
	}

	const labels = new Map<string, string>();
	for (const [base, group] of byBase) {
		if (group.length === 1) {
			labels.set(group[0].id, base);
			continue;
		}
		const maxDepth = Math.max(...group.map((tab) => splitPathSegments(tab.filePath).length));
		for (const tab of group) {
			const parts = splitPathSegments(tab.filePath);
			let label = base;
			for (let depth = 2; depth <= maxDepth; depth++) {
				const candidate = parts.slice(-depth).join("/");
				const collision = group.some(
					(other) => other.id !== tab.id && splitPathSegments(other.filePath).slice(-depth).join("/") === candidate,
				);
				label = candidate;
				if (!collision) break;
			}
			labels.set(tab.id, label);
		}
	}
	return labels;
}

export function getActiveTab(state: TabsState): DocumentTab | null {
	if (!state.activeId) return null;
	return state.tabs.find((tab) => tab.id === state.activeId) || null;
}

export function saveActiveScroll(state: TabsState, scrollY: number): TabsState {
	const active = getActiveTab(state);
	if (!active) return state;
	const safeScroll = Number.isFinite(scrollY) ? Math.max(0, scrollY) : 0;
	if (active.scrollY === safeScroll && active.scrollPositions[active.historyIndex] === safeScroll) {
		return state;
	}
	return {
		...state,
		tabs: state.tabs.map((tab) => {
			if (tab.id !== active.id) return tab;
			const scrollPositions = tab.scrollPositions.slice();
			scrollPositions[tab.historyIndex] = safeScroll;
			return { ...tab, scrollY: safeScroll, scrollPositions };
		}),
	};
}

export function openTab(
	state: TabsState,
	filePath: string,
	leavingScrollY?: number,
): { state: TabsState; tab: DocumentTab; created: boolean } {
	const baseState = leavingScrollY !== undefined ? saveActiveScroll(state, leavingScrollY) : state;
	const existing = baseState.tabs.find((tab) => tab.filePath === filePath);
	if (existing) {
		return {
			state: baseState.activeId === existing.id ? baseState : { ...baseState, activeId: existing.id },
			tab: existing,
			created: false,
		};
	}

	const tab: DocumentTab = {
		id: `tab-${baseState.nextId}`,
		filePath,
		history: [filePath],
		historyIndex: 0,
		scrollPositions: [0],
		scrollY: 0,
		title: fileBaseName(filePath),
	};
	return {
		state: {
			tabs: [...baseState.tabs, tab],
			activeId: tab.id,
			nextId: baseState.nextId + 1,
		},
		tab,
		created: true,
	};
}

export function activateTab(
	state: TabsState,
	tabId: string,
	leavingScrollY?: number,
): { state: TabsState; tab: DocumentTab | null } {
	const baseState = leavingScrollY !== undefined ? saveActiveScroll(state, leavingScrollY) : state;
	const target = baseState.tabs.find((tab) => tab.id === tabId) || null;
	if (!target) {
		return { state: baseState, tab: null };
	}
	return {
		state: baseState.activeId === target.id ? baseState : { ...baseState, activeId: target.id },
		tab: target,
	};
}

export function navigateActiveTab(
	state: TabsState,
	filePath: string,
	targetHistoryIndex?: number,
	leavingScrollY?: number,
): TabsState {
	const baseState = leavingScrollY !== undefined ? saveActiveScroll(state, leavingScrollY) : state;
	const active = getActiveTab(baseState);
	if (!active) {
		return openTab(baseState, filePath).state;
	}
	if (targetHistoryIndex === undefined) {
		const other = baseState.tabs.find((tab) => tab.id !== active.id && tab.filePath === filePath);
		if (other) {
			return baseState.activeId === other.id ? baseState : { ...baseState, activeId: other.id };
		}
	}

	return {
		...baseState,
		tabs: baseState.tabs.map((tab) => {
			if (tab.id !== active.id) return tab;
			if (
				targetHistoryIndex !== undefined &&
				targetHistoryIndex >= 0 &&
				targetHistoryIndex < tab.history.length &&
				tab.history[targetHistoryIndex] === filePath
			) {
				const scrollY = tab.scrollPositions[targetHistoryIndex] ?? 0;
				return {
					...tab,
					filePath,
					historyIndex: targetHistoryIndex,
					scrollY,
					title: fileBaseName(filePath),
				};
			}
			if (tab.history[tab.historyIndex] === filePath) {
				return tab;
			}
			const history = tab.history.slice(0, tab.historyIndex + 1);
			history.push(filePath);
			const scrollPositions = tab.scrollPositions.slice(0, tab.historyIndex + 1);
			scrollPositions.push(0);
			return {
				...tab,
				filePath,
				history,
				historyIndex: history.length - 1,
				scrollPositions,
				scrollY: 0,
				title: fileBaseName(filePath),
			};
		}),
	};
}

export function closeTab(
	state: TabsState,
	tabId: string,
): { state: TabsState; nextActiveTab: DocumentTab | null; shouldCloseWindow: boolean } {
	const index = state.tabs.findIndex((tab) => tab.id === tabId);
	if (index === -1) {
		return { state, nextActiveTab: getActiveTab(state), shouldCloseWindow: false };
	}
	if (state.tabs.length === 1) {
		return { state, nextActiveTab: null, shouldCloseWindow: true };
	}
	const remaining = state.tabs.filter((tab) => tab.id !== tabId);
	if (state.activeId !== tabId) {
		return {
			state: { ...state, tabs: remaining },
			nextActiveTab: getActiveTab({ ...state, tabs: remaining }),
			shouldCloseWindow: false,
		};
	}
	const nextIndex = index < remaining.length ? index : index - 1;
	const nextActiveTab = remaining[nextIndex];
	return {
		state: { ...state, tabs: remaining, activeId: nextActiveTab.id },
		nextActiveTab,
		shouldCloseWindow: false,
	};
}

export function cycleTabId(state: TabsState, step: -1 | 1): string | null {
	if (state.tabs.length < 2) return null;
	const currentIndex = state.tabs.findIndex((tab) => tab.id === state.activeId);
	if (currentIndex === -1) return state.tabs[0].id;
	const nextIndex = (currentIndex + step + state.tabs.length) % state.tabs.length;
	return state.tabs[nextIndex].id;
}

export function isEmptyConfigError(filePath: string, error?: string): boolean {
	return !filePath && !!error && error.startsWith("No Markdown file path configured");
}
