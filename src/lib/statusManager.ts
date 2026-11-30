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
