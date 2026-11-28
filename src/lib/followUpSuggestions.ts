// Suggested follow-up actions ("Lovable-style" UX).
//
// The skill-injected system prompt instructs the model to end code/design
// replies with a machine-readable footer:
//
//   <openbeni-suggestions>["Add mobile drawer","Debounce search","..."]</openbeni-suggestions>
//
// The footer is never meant for human eyes: this module extracts the raw JSON
// array, sanitizes it (max 3 short strings), and returns the message content
// with the footer removed — including a trailing *partial* footer while the
// stream is still in flight, so users never see the raw tag.

const COMPLETE_TAG_RE =
  /<openbeni-suggestions\b[^>]*>([\s\S]*?)<\/openbeni-suggestions\s*>/gi;
const PARTIAL_TRAILING_TAG_RE = /<openbeni-suggestions\b[\s\S]*$/i;

const MAX_SUGGESTIONS = 3;
const MAX_SUGGESTION_LENGTH = 140;

export interface FollowUpSuggestionsResult {
  /** Message content with the footer (complete or in-flight partial) removed. */
  text: string;
  /** Up to 3 sanitized, de-duplicated suggestions (empty when absent/malformed). */
  suggestions: string[];
}

function sanitizeItem(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.replace(/\s+/g, " ").trim();
  // Strip leading bullets/numbering the model may add despite instructions.
  value = value.replace(/^(?:[-*•–]|\d{1,2}[.)])\s+/, "").trim();
  // Collapse accidental wrapping quotes.
  value = value.replace(/^["'«»]+|["'«»]+$/g, "").trim();
  if (value.length < 3) return null;
  if (value.length > MAX_SUGGESTION_LENGTH) {
    value = `${value.slice(0, MAX_SUGGESTION_LENGTH - 1).trimEnd()}…`;
  }
  return value;
}

function parseSuggestionsJson(inner: string): unknown[] {
  const trimmed = inner.trim();
  const attempts = [trimmed];
  // Tolerate single quotes and trailing commas — models get close but not always exact.
  attempts.push(trimmed.replace(/'/g, '"').replace(/,\s*([\]}])/g, "$1"));
  for (const attempt of attempts) {
    try {
      const parsed = JSON.parse(attempt) as unknown;
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // try next strategy
    }
  }
  return [];
}

/**
 * Splits a raw assistant message into its human-readable text and the
 * sanitized follow-up suggestions embedded in the footer tag.
 */
export function extractFollowUpSuggestions(
  content: string,
): FollowUpSuggestionsResult {
  if (!content || !content.includes("<openbeni-suggestions")) {
    return { text: content, suggestions: [] };
  }

  let inner: string | null = null;
  for (const match of content.matchAll(COMPLETE_TAG_RE)) {
    inner = match[1] ?? null; // keep the LAST complete footer
  }

  const withoutComplete = content.replace(COMPLETE_TAG_RE, "");
  const withoutPartial = withoutComplete.replace(PARTIAL_TRAILING_TAG_RE, "");
  const text = withoutPartial.replace(/[ \t]+\n/g, "\n").trimEnd();

  let suggestions: string[] = [];
  if (inner !== null) {
    const seen = new Set<string>();
    for (const raw of parseSuggestionsJson(inner)) {
      const item = sanitizeItem(raw);
      if (!item) continue;
      const key = item.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      suggestions.push(item);
      if (suggestions.length >= MAX_SUGGESTIONS) break;
    }
  }

  return { text, suggestions };
}

/** Convenience helper for export paths: drop the footer entirely. */
export function stripFollowUpSuggestions(content: string): string {
  return extractFollowUpSuggestions(content).text;
}
