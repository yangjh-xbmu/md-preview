import { rememberClosed, takeClosed, type ClosedTab } from "../src/closedTabs";
import {
	activateTab,
	closeTab,
	cycleTabId,
	fileBaseName,
	getActiveTab,
	initialTabsState,
	isEmptyConfigError,
	navigateActiveTab,
	openTab,
	saveActiveScroll,
	tabDisplayLabels,
} from "../src/tabs";

const assert = (condition: boolean, message: string) => {
	if (!condition) throw new Error(message);
};

// Open and deduplicate
let state = initialTabsState;
let res = openTab(state, "/docs/a/alpha.md");
state = res.state;
assert(res.created && state.tabs.length === 1 && state.activeId === res.tab.id, "first open creates tab");

res = openTab(state, "/docs/b/beta.md", 360);
state = res.state;
assert(res.created && state.tabs.length === 2, "second open creates tab");
assert(state.tabs[0].scrollY === 360, "leaving scroll saved on previous tab");

const alphaId = state.tabs[0].id;
const betaId = state.tabs[1].id;

// Duplicate open reuses tab and preserves scroll/history
res = openTab(state, "/docs/a/alpha.md", 120);
state = res.state;
assert(!res.created && state.tabs.length === 2 && state.activeId === alphaId, "duplicate open activates existing tab");
assert(getActiveTab(state)?.scrollY === 360, "re-activated tab keeps scroll");
assert(state.tabs[1].scrollY === 120, "beta scroll saved when leaving via duplicate open");

// Wiki navigation isolates history per tab
state = navigateActiveTab(state, "/docs/a/sub.md", undefined, 420);
const activeAfterWiki = getActiveTab(state);
assert(activeAfterWiki?.id === alphaId, "wiki stays on alpha tab");
assert(activeAfterWiki?.filePath === "/docs/a/sub.md", "wiki updates active tab path");
assert(activeAfterWiki?.history.join(",") === "/docs/a/alpha.md,/docs/a/sub.md", "alpha history tracks subpage");
assert(activeAfterWiki?.scrollY === 0, "wiki resets scroll to top");
assert(state.tabs[1].history.join(",") === "/docs/b/beta.md", "beta history unaffected");

// Switch to beta and back, history and scroll restored
const backToBeta = activateTab(state, betaId, 200);
state = backToBeta.state;
assert(getActiveTab(state)?.scrollY === 120, "beta scroll restored");
assert(getActiveTab(state)?.historyIndex === 0, "beta history index isolated");

const backToAlpha = activateTab(state, alphaId, 80);
state = backToAlpha.state;
assert(getActiveTab(state)?.filePath === "/docs/a/sub.md", "alpha stays on subpage");
assert(getActiveTab(state)?.scrollY === 200, "alpha subpage scroll restored");

// Back in alpha history restores root scroll
state = navigateActiveTab(state, "/docs/a/alpha.md", 0, 210);
assert(getActiveTab(state)?.filePath === "/docs/a/alpha.md", "history back moves path");
assert(getActiveTab(state)?.scrollY === 420, "history back restores root scroll");

// Wiki navigation to a path already open in another tab activates it without creating duplicates
const beforeWikiDedup = state;
state = navigateActiveTab(beforeWikiDedup, "/docs/b/beta.md", undefined, 333);
assert(state.tabs.length === 2, "wiki navigation to open tab does not duplicate tabs");
assert(state.activeId === betaId, "wiki navigation activates existing tab");
assert(getActiveTab(state)?.scrollY === 80, "existing tab keeps its scroll");
assert(state.tabs[0].filePath === "/docs/a/alpha.md" && state.tabs[0].scrollY === 333, "origin tab preserves path and leaving scroll");
state = activateTab(state, alphaId).state;

// Wiki navigation back to a path only in the same tab's history keeps in-tab history semantics
state = navigateActiveTab(state, "/docs/a/sub.md", undefined, 333);
state = navigateActiveTab(state, "/docs/a/alpha.md", undefined, 150);
assert(state.tabs.length === 2 && state.activeId === alphaId, "same-tab wiki revisit stays in current tab");
assert(getActiveTab(state)?.history.join(",") === "/docs/a/alpha.md,/docs/a/sub.md,/docs/a/alpha.md", "same-tab wiki revisit appends history");
state = navigateActiveTab(state, "/docs/a/sub.md", 1, 100);
state = navigateActiveTab(state, "/docs/a/alpha.md", 0, 200);
assert(getActiveTab(state)?.scrollY === 333, "original root history entry intact");

// Duplicate basenames get distinguishing labels
const withDup = openTab(openTab(state, "/x/dir1/README.md").state, "/x/dir2/README.md").state;
const labels = tabDisplayLabels(withDup.tabs);
assert(labels.get(withDup.tabs[2].id) === "dir1/README.md", "first duplicate basename includes parent");
assert(labels.get(withDup.tabs[3].id) === "dir2/README.md", "second duplicate basename includes parent");
assert(labels.get(alphaId) === "alpha.md", "unique basename stays short");
assert(fileBaseName("C:\\notes\\demo.md") === "demo.md", "windows basename handled");

// Deep duplicate basename collision
const deepLabels = tabDisplayLabels([
	{ id: "1", filePath: "/a/sub/README.md" },
	{ id: "2", filePath: "/b/sub/README.md" },
]);
assert(deepLabels.get("1") === "a/sub/README.md" && deepLabels.get("2") === "b/sub/README.md", "deep parent disambiguation");

// Cycling wraps around
assert(cycleTabId(withDup, 1) === withDup.tabs[0].id, "cycle forward wraps to first");
assert(cycleTabId(withDup, -1) === withDup.tabs[2].id, "cycle backward moves left");
assert(cycleTabId(openTab(initialTabsState, "/only.md").state, 1) === null, "single tab does not cycle");

// Close background tab keeps active
const closeBg = closeTab(withDup, alphaId);
assert(!closeBg.shouldCloseWindow && closeBg.state.activeId === withDup.activeId, "closing background keeps active");
assert(closeBg.state.tabs.length === 3, "background tab removed");

// Close active middle tab prefers right neighbor
const gamma = openTab(closeBg.state, "/x/dir3/gamma.md").state;
const midId = gamma.tabs[1].id;
const focusMid = activateTab(gamma, midId).state;
const closeMid = closeTab(focusMid, midId);
assert(closeMid.nextActiveTab?.id === gamma.tabs[2].id, "closing active prefers right neighbor");

// Close rightmost active tab prefers left neighbor
const lastId = closeMid.state.tabs[closeMid.state.tabs.length - 1].id;
const focusLast = activateTab(closeMid.state, lastId).state;
const closeLast = closeTab(focusLast, lastId);
assert(closeLast.nextActiveTab?.id === closeMid.state.tabs[closeMid.state.tabs.length - 2].id, "closing rightmost prefers left neighbor");

// Closing last remaining tab requests window close
const single = openTab(initialTabsState, "/only.md").state;
const closeOnly = closeTab(single, single.tabs[0].id);
assert(closeOnly.shouldCloseWindow && closeOnly.state.tabs.length === 1, "closing final tab closes window without wiping tab");

// Empty config error detection & scroll clamping
assert(isEmptyConfigError("", "No Markdown file path configured. Run with md-preview <file.md>."), "empty config detected");
assert(!isEmptyConfigError("/a.md", "No Markdown file path configured."), "real path is not empty config");
const clamped = saveActiveScroll(single, -50);
assert(getActiveTab(clamped)?.scrollY === 0, "negative scroll clamped to zero");

const closedPath = (i: number) => `/docs/${i}.md`;
let closed: readonly ClosedTab[] = [];
for (let i = 0; i < 12; i++) {
	closed = rememberClosed(Object.freeze(closed), { filePath: closedPath(i), scrollY: i });
}
assert(closed.length === 10 && closed[9].scrollY === 2, "keep only the ten most recent documents");
const refreshed = rememberClosed(closed, { filePath: closedPath(5), scrollY: 155 });
assert(refreshed.length === 10 && refreshed[0].scrollY === 155, "move duplicate to front with latest scroll");
const newest = takeClosed(refreshed);
assert(newest.entry?.filePath === closedPath(5) && newest.remaining[0].scrollY === 11, "pop in reverse close order");
const selected = takeClosed(refreshed, closedPath(8));
assert(selected.entry?.scrollY === 8 && selected.remaining.length === 9, "restore a specific document");
assert(takeClosed(refreshed, "/missing.md").remaining.length === 10, "unknown path keeps existing history");
assert(takeClosed([]).entry === null, "no closed tabs to reopen");

console.log("tabs state: pass");
