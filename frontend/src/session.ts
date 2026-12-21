export const sessionStorageKey = "md-preview.session";
export const sessionVersion = 1;

export type TabSession = {
	version: 1;
	paths: string[];
	activePath: string;
};

type SessionStorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function getStorage(storage?: SessionStorageLike | null): SessionStorageLike | null {
	if (storage !== undefined) return storage;
	try {
		return typeof window !== "undefined" ? window.localStorage : null;
	} catch {
		return null;
	}
}

function isAbsoluteMarkdownPath(value: unknown): value is string {
	if (typeof value !== "string" || !value || value !== value.trim()) return false;
	if (/[\0\r\n]/.test(value)) return false;
	const isAbs =
		(value.startsWith("/") && !value.startsWith("//")) ||
		/^[A-Za-z]:[\\/]/.test(value) ||
		/^\\\\[^\\/]+[\\/][^\\/]+/.test(value);
	if (!isAbs) return false;
	const lower = value.toLowerCase();
	return lower.endsWith(".md") || lower.endsWith(".markdown");
}

function normalizeSession(paths: unknown, activePath: unknown): TabSession | null {
	if (!Array.isArray(paths)) return null;
	const seen = new Set<string>();
	const validPaths: string[] = [];
	for (const entry of paths) {
		if (!isAbsoluteMarkdownPath(entry) || seen.has(entry)) continue;
		seen.add(entry);
		validPaths.push(entry);
	}
	if (validPaths.length === 0) return null;
	const resolvedActive =
		isAbsoluteMarkdownPath(activePath) && seen.has(activePath) ? activePath : validPaths[0];
	return {
		version: sessionVersion,
		paths: validPaths,
		activePath: resolvedActive,
	};
}

export function loadSession(storage?: SessionStorageLike | null): TabSession | null {
	const store = getStorage(storage);
	if (!store) return null;
	try {
		const raw = store.getItem(sessionStorageKey);
		if (!raw) return null;
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
		const record = parsed as Record<string, unknown>;
		if (record.version !== sessionVersion) return null;
		return normalizeSession(record.paths, record.activePath);
	} catch {
		return null;
	}
}

export function saveSession(paths: string[], activePath: string, storage?: SessionStorageLike | null): void {
	const store = getStorage(storage);
	if (!store) return;
	const session = normalizeSession(paths, activePath);
	if (!session) {
		clearSession(store);
		return;
	}
	try {
		store.setItem(sessionStorageKey, JSON.stringify(session));
	} catch {
		/* Ignore unavailable or full storage. */
	}
}

export function clearSession(storage?: SessionStorageLike | null): void {
	const store = getStorage(storage);
	if (!store) return;
	try {
		store.removeItem(sessionStorageKey);
	} catch {
		/* Ignore unavailable storage. */
	}
}
