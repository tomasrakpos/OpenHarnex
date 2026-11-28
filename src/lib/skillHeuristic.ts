// Local keyword heuristic for routing an AUTO-mode turn to a project pipeline
// (game / website) when the backend skill classifier is unavailable (network
// error) or itself reported `fallback` (its LLM call failed/timed out and the
// category is only a safe default, not a real classification).
//
// This mirrors what the website pipeline already gets for the demo build model
// and exists so an explicit "برام یک بازی بساز" request still builds a game and
// lights up the preview panel instead of falling into the plain chat mock.
// It is intentionally conservative: no match ⇒ null, and manual skillMode
// always wins upstream because this helper is only consulted for auto routing.

import type { SkillId } from "@/lib/types";

const GAME_PATTERNS: RegExp[] = [
  /بازی/i,
  /\b(game|games|gaming|arcade|platformer|shooter|tetris|snake|flappy|pac[- ]?man|video\s?game|rpg|roguelike)\b/i,
  /\b(بازی\s*ساز|new\s*game)\b/i,
];

const WEBSITE_PATTERNS: RegExp[] = [
  /وب[-\s]?سایت|وبسایت/i,
  /\b(website|web[- ]?app|landing(?:\s*page)?|portfolio|dashboard|homepage|web\s*site|site)\b/i,
  /سایت/i,
  /داشبورد|پورتفولیو|فرم\s*ورود|صفحه\s*(وب|اینترنت|خانه)?/i,
];

function countMatches(text: string, patterns: RegExp[]): number {
  let total = 0;
  for (const re of patterns) {
    const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    const matches = text.match(global);
    if (matches) total += matches.length;
  }
  return total;
}

/**
 * Infers a project category from free text. Returns null when there is no
 * explicit signal so the caller can keep its existing default.
 * When both families match, the higher occurrence count wins; ties favor
 * `game` because game-building is the pipeline this heuristic exists for.
 */
export function inferSkillFromText(text: string): SkillId | null {
  if (!text || !text.trim()) return null;
  const sample = text.slice(0, 4_000); // classifier-sized window, avoid pathological inputs
  const game = countMatches(sample, GAME_PATTERNS);
  const website = countMatches(sample, WEBSITE_PATTERNS);
  if (game === 0 && website === 0) return null;
  if (game >= website) return "game";
  return "website";
}

/**
 * Uses the latest user message as the primary signal (the classifier does the
 * same for follow-ups via the active category), then falls back to the two
 * most recent user turns for context.
 */
export function inferSkillFromMessages(
  messages: Array<{ role: string; content: string }>,
): SkillId | null {
  const users = messages.filter((m) => m.role === "user" && m.content?.trim());
  if (users.length === 0) return null;
  // Prefer the latest user turn only; mixing in older turns would flip a
  // follow-up like "add double jump" back onto the wrong pipeline.
  const latest = users[users.length - 1];
  const inferred = inferSkillFromText(latest?.content ?? "");
  if (inferred) return inferred;
  // No explicit keyword in the follow-up: keep prior project context if the
  // immediately preceding user turn was explicit (e.g. first turn said "build a game").
  for (let i = users.length - 2; i >= Math.max(0, users.length - 3); i -= 1) {
    const prior = inferSkillFromText(users[i]?.content ?? "");
    if (prior) return prior;
  }
  return null;
}
