// Harnex Studio — library preferences (favorites & recents).
//
// Stored locally per browser; entries are stable catalog ids
// (`comp:<type>` / `tpl:<id>` / `saved:<id>`). Pure module so tests can
// exercise it without React.

const STORAGE_KEY = "openharnex-studio-library-prefs";
const MAX_RECENTS = 10;
const MAX_FAVORITES = 60;

export interface LibraryPrefs {
  favorites: string[];
  recents: string[];
}

const EMPTY: LibraryPrefs = { favorites: [], recents: [] };

function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

export function loadLibraryPrefs(): LibraryPrefs {
  if (!isBrowser()) return { ...EMPTY };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<LibraryPrefs>;
    const favorites = Array.isArray(parsed.favorites) ? parsed.favorites.filter((x): x is string => typeof x === "string").slice(0, MAX_FAVORITES) : [];
    const recents = Array.isArray(parsed.recents) ? parsed.recents.filter((x): x is string => typeof x === "string").slice(0, MAX_RECENTS) : [];
    return { favorites: [...new Set(favorites)], recents: [...new Set(recents)] };
  } catch {
    return { ...EMPTY };
  }
}

function save(prefs: LibraryPrefs): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Storage full or blocked — preferences are best-effort.
  }
}

export function toggleFavorite(id: string): LibraryPrefs {
  const prefs = loadLibraryPrefs();
  const next = prefs.favorites.includes(id) ? prefs.favorites.filter((x) => x !== id) : [id, ...prefs.favorites].slice(0, MAX_FAVORITES);
  const updated = { ...prefs, favorites: next };
  save(updated);
  return updated;
}

export function pushRecent(id: string): LibraryPrefs {
  const prefs = loadLibraryPrefs();
  const next = [id, ...prefs.recents.filter((x) => x !== id)].slice(0, MAX_RECENTS);
  const updated = { ...prefs, recents: next };
  save(updated);
  return updated;
}

/** Test helper — clears stored prefs. */
export function resetLibraryPrefs(): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
