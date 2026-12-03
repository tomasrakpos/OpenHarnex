// localStorage-backed recents/favorites for the universal icon picker.
// Mirrors libraryPrefs.ts (same storage conventions, separate key).

const KEY = "openharnex-studio-icon-prefs";
const MAX_RECENTS = 12;
const MAX_FAVORITES = 80;

interface IconPrefs {
  recents: string[];
  favorites: string[];
}

function read(): IconPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { recents: [], favorites: [] };
    const parsed = JSON.parse(raw) as Partial<IconPrefs>;
    return {
      recents: Array.isArray(parsed.recents) ? parsed.recents.filter((k) => typeof k === "string").slice(0, MAX_RECENTS) : [],
      favorites: Array.isArray(parsed.favorites) ? parsed.favorites.filter((k) => typeof k === "string").slice(0, MAX_FAVORITES) : [],
    };
  } catch {
    return { recents: [], favorites: [] };
  }
}

function write(prefs: IconPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // storage full/blocked — recents are a convenience, never fatal
  }
}

export function getRecentIcons(): string[] {
  return read().recents;
}

export function getFavoriteIcons(): string[] {
  return read().favorites;
}

export function pushRecentIcon(key: string): string[] {
  const prefs = read();
  const recents = [key, ...prefs.recents.filter((k) => k !== key)].slice(0, MAX_RECENTS);
  write({ ...prefs, recents });
  return recents;
}

export function toggleFavoriteIcon(key: string): string[] {
  const prefs = read();
  const favorites = prefs.favorites.includes(key)
    ? prefs.favorites.filter((k) => k !== key)
    : [key, ...prefs.favorites].slice(0, MAX_FAVORITES);
  write({ ...prefs, favorites });
  return favorites;
}

export function isFavoriteIcon(key: string): boolean {
  return read().favorites.includes(key);
}