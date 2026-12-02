/**
 * Windowing for long pick lists (model menus). Rendering hundreds of rich rows
 * at once froze phones for seconds, so lists show only the top N (already
 * ordered by importance: routers, native models, free, favourites…) until the
 * user types; a query then scans precomputed lowercase haystacks (cheap, no
 * DOM) and renders at most `maxResults` matches.
 */

export type MenuWindowOptions = {
  /** Rows shown before the user types. */
  initialCount: number;
  /** Extra rows revealed with "show more" (added to initialCount). */
  extra?: number;
  /** Hard cap on rows rendered for a query. */
  maxResults: number;
};

export type MenuWindowResult<T> = {
  rows: T[];
  /** Items not rendered (beyond the window or beyond maxResults). */
  hidden: number;
  /** True while a non-empty query is applied. */
  searching: boolean;
  /** Total matches for the query (or the total size when not searching). */
  total: number;
};

export function normalizeSearchText(value: string): string {
  return value
    .toLocaleLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f\u064B-\u065F\u0670]/g, "") // Latin accents + Arabic/Persian diacritics
    .replace(/[\u064A]/g, "\u06CC") // Arabic yeh -> Persian yeh
    .replace(/[\u0643]/g, "\u06A9") // Arabic kaf -> Persian keheh
    .replace(/[\s\-_/.:]+/g, " ")
    .trim();
}

/**
 * @param items     ordered list (most important first)
 * @param haystacks normalizeSearchText() output per item (same order)
 * @param isPinned  rows that must stay visible in the collapsed view (e.g. the selected model)
 */
export function windowMenuItems<T>(
  items: readonly T[],
  haystacks: readonly string[],
  query: string,
  options: MenuWindowOptions,
  isPinned?: (item: T) => boolean,
): MenuWindowResult<T> {
  const q = normalizeSearchText(query);
  if (!q) {
    const limit = Math.max(0, options.initialCount + (options.extra ?? 0));
    const rows = items.slice(0, limit);
    if (isPinned && items.length > limit) {
      for (let i = limit; i < items.length; i += 1) {
        if (isPinned(items[i])) rows.push(items[i]);
      }
    }
    return { rows, hidden: items.length - rows.length, searching: false, total: items.length };
  }
  const terms = q.split(" ").filter(Boolean);
  const rows: T[] = [];
  let total = 0;
  for (let i = 0; i < items.length; i += 1) {
    const hay = haystacks[i] ?? "";
    let ok = true;
    for (const term of terms) {
      if (!hay.includes(term)) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    total += 1;
    if (rows.length < options.maxResults) rows.push(items[i]);
  }
  return { rows, hidden: total - rows.length, searching: true, total };
}
