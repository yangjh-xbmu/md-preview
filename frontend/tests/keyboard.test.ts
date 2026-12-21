import { getTabCycleStep, isFullscreenShortcut, isQuitShortcut } from "../src/keyboard";

type ShortcutEvent = {
	key: string;
	altKey: boolean;
	ctrlKey: boolean;
	metaKey: boolean;
	shiftKey: boolean;
};

const event = (overrides: Partial<ShortcutEvent> = {}): ShortcutEvent => ({
	key: "F11",
	altKey: false,
	ctrlKey: false,
	metaKey: false,
	shiftKey: false,
	...overrides,
});

const assert = (condition: boolean, message: string) => {
	if (!condition) {
		throw new Error(message);
	}
};

assert(isFullscreenShortcut(event()), "F11 should toggle full screen");
assert(isFullscreenShortcut(event({ altKey: true })), "Option+F11 should toggle full screen");
assert(!isFullscreenShortcut(event({ ctrlKey: true })), "Ctrl+F11 should not toggle full screen");
assert(!isFullscreenShortcut(event({ metaKey: true })), "Cmd+F11 should not toggle full screen");
assert(!isFullscreenShortcut(event({ shiftKey: true })), "Shift+F11 should not toggle full screen");

assert(isQuitShortcut(event({ key: "q", ctrlKey: true })), "Ctrl+Q should quit");
assert(isQuitShortcut(event({ key: "Q", ctrlKey: true })), "Ctrl+Q should normalize the key case");
assert(!isQuitShortcut(event({ key: "q", metaKey: true })), "Cmd+Q should not use the Ctrl+Q shortcut");
assert(!isQuitShortcut(event({ key: "q", ctrlKey: true, altKey: true })), "Ctrl+Alt+Q should not quit");
assert(!isQuitShortcut(event({ key: "q", ctrlKey: true, shiftKey: true })), "Ctrl+Shift+Q should not quit");

assert(getTabCycleStep(event({ key: "Tab", ctrlKey: true })) === 1, "Ctrl+Tab should cycle next");
assert(getTabCycleStep(event({ key: "Tab", ctrlKey: true, shiftKey: true })) === -1, "Ctrl+Shift+Tab should cycle previous");
assert(getTabCycleStep(event({ key: "Tab", metaKey: true })) === null, "Cmd+Tab should not cycle tabs");
assert(getTabCycleStep(event({ key: "Tab", ctrlKey: true, altKey: true })) === null, "Ctrl+Alt+Tab should not cycle tabs");
assert(getTabCycleStep(event({ key: "Tab" })) === null, "plain Tab should not cycle tabs");

console.log("keyboard shortcuts: pass");
