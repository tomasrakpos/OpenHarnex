/**
 * Bilingual (Persian + Latin) fuzzy search: normalization-aware scoring for
 * chat/message content and titles. Zero dependencies, deterministic.
 *
 * Scoring (higher is better, 0 = no match):
 *  - exact target match:            100
 *  - target starts with query:       90
 *  - query appears as substring:     60..80 (earlier is better)
 *  - query is a word-prefix of any target word: 70
 *  - every query token is a substring:  40..59
 *  - full subsequence match:         <= 30
 *  - no match:                        0
 */

export function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u0600-\u06FF]/g, (ch) => {
      // Normalize Arabic letter variants to their Persian/unified forms & strip diacritics
      switch (ch) {
        case "ي": return "ی";
        case "ك": return "ک";
        case "ة": return "ه";
        case "ۀ": return "ه";
        case "أ":
        case "إ":
        case "آ":
        case "ٱ": return "ا";
        default: return ch;
      }
    })
    .replace(/[ً-ٰٟـ]/g, "") // Arabic diacritics + tatweel
    .replace(/[‌‍‎‏\ufeff]/g, "") // ZWNJ/ZWJ & bidi marks (هدف: «نمیشود» === «نمی‌شود»)
    .replace(/\s+/g, " ")
    .trim();
}

export function fuzzyScore(query: string, target: string): number {
  const q = normalizeSearchText(query);
  if (!q) return 0;
  const t = normalizeSearchText(target);
  if (!t) return 0;

  if (t === q) return 100;
  if (t.startsWith(q)) return 90;

  const idx = t.indexOf(q);
  if (idx > 0) return Math.max(60, 80 - Math.floor(idx / 8));

  // Word-prefix of any token (cheaper than full substring, still precise)
  const tTokens = t.split(" ");
  if (tTokens.some((tok) => tok.startsWith(q))) return 70;

  // All query tokens appear somewhere in the target
  const qTokens = q.split(" ").filter(Boolean);
  if (qTokens.length > 1 && qTokens.every((tok) => t.includes(tok))) {
    return Math.max(40, 58 - qTokens.length * 3);
  }

  // Subsequence (classic fuzzy) as the last resort
  let i = 0;
  for (let j = 0; j < t.length && i < q.length; j += 1) {
    if (t.charCodeAt(j) === q.charCodeAt(i)) i += 1;
  }
  if (i === q.length) return Math.max(10, 30 - Math.floor((t.length - q.length) / 4));

  return 0;
}

/** A match needs at least this score; below it, the row is treated as unrelated. */
export const FUZZY_MIN_SCORE = 10;
