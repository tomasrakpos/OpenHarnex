/**
 * Phase 7: Dynamic Status Manager (`statusManager.ts`).
 *
 * Guarantees that the streaming action status is ALWAYS reset before a new
 * prompt is submitted and recomputed strictly from the raw user input of the
 * current turn — preventing stale statuses (like «در حال ساخت صفحه ورود...»)
 * from ever carrying over into subsequent prompts.
 */

import {
  extractDynamicStreamStatus,
  generateActionStatus,
  type ActionStatusMode,
} from "@/lib/actionStatus";
import { inferSkillFromText } from "@/lib/skillHeuristic";

export function getDynamicStatus(
  prompt: string,
  lang: "en" | "fa" = "fa",
  mode: ActionStatusMode = "chat",
  streamContext?: { reasoning?: string; streamText?: string },
): string {
  if (streamContext && (streamContext.reasoning || streamContext.streamText)) {
    return extractDynamicStreamStatus({
      userPrompt: prompt,
      reasoning: streamContext.reasoning,
      streamText: streamContext.streamText,
      lang,
      mode,
    });
  }
  return generateActionStatus(prompt, lang, mode);
}

export interface StatusStoreTarget {
  setStatusMessage: (status: string) => void;
}

/**
 * Resets previous status immediately, then assigns the newly derived dynamic
 * status for `userInput`.
 */
export function onUserSubmitStatus(
  store: StatusStoreTarget,
  userInput: string,
  lang: "en" | "fa" = "fa",
  mode: ActionStatusMode = "chat",
): string {
  // ۱. بلافاصله استاتوس قبلی را پاک کن تا متن قدیمی نمایش داده نشود
  store.setStatusMessage("");
  // ۲. استاتوس جدید را صرفاً بر اساس پیام فعلی تولید و ثبت کن
  const next = getDynamicStatus(userInput, lang, mode);
  store.setStatusMessage(next);
  return next;
}

/**
 * Picks the status vocabulary from what is actually happening this turn:
 * 1. the skill the backend classified for this reply (most reliable),
 * 2. a pinned website/game mode (kept for API compatibility),
 * 3. a local keyword guess on the current prompt,
 * 4. whether the chat is already a project (follow-up edits).
 * Never returns a build status for an ordinary question.
 */
export function resolveStatusMode(input: {
  skillId?: string | null;
  skillMode?: string | null;
  prompt?: string;
  previewEnabled?: boolean;
}): ActionStatusMode {
  if (input.skillId === "website" || input.skillId === "game") return input.skillId;
  if (input.skillId === "chat" || input.skillId === "deep_thinking") return "chat";
  if (input.skillMode === "website" || input.skillMode === "game") return input.skillMode;
  const guessed = input.prompt ? inferSkillFromText(input.prompt) : null;
  if (guessed === "website" || guessed === "game") return guessed;
  return input.previewEnabled ? "website" : "chat";
}
