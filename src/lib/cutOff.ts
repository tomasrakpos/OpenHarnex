/**
 * Is a stored assistant reply cut off, and how do we say so?
 *
 * A reply is cut off when the model stopped because it ran out of room (finish reason `length` / `max_tokens`) or
 * when the connection simply ended inside the answer (no finish reason, no `[DONE]`, and the reply stops in the
 * middle of a code block or a file). Both used to be stored as finished answers.
 */
import { endsInsideCodeFence, looksIncompleteCode } from "@/lib/codeCompleteness";
import { extractStreamingProjectFiles } from "@/lib/codefiles";
import { uid } from "@/lib/id";
import { isOutputLimitFinish } from "@/lib/outputLimit";
import type { Message } from "@/lib/types";

/** Recorded as the finish reason when the stream ended without one (the connection just stopped). */
export const UNTERMINATED_FINISH = "unterminated";

/** What to store as `stats.finishReason`: the real one, or a marker when the stream ended without any ending. */
export function recordedFinishReason(result: { finishReason?: string; terminated?: boolean; text: string }): string | undefined {
  if (result.finishReason) return result.finishReason;
  if (result.terminated === false && result.text.trim()) return UNTERMINATED_FINISH;
  return undefined;
}

/** True when the reply ends inside a code fence, or inside a file that does not look finished. */
export function endsMidFile(content: string): boolean {
  if (!content.trim()) return false;
  if (endsInsideCodeFence(content)) {
    const { files, inProgressFile } = extractStreamingProjectFiles(content);
    const open = inProgressFile ? files.find((file) => file.path === inProgressFile) : undefined;
    // A forgotten closing fence on a complete file is not a cut-off.
    if (open && !looksIncompleteCode(open.content, open.language)) return false;
    return true;
  }
  return false;
}

export function replyIsCutOff(message: Pick<Message, "role" | "content" | "status" | "stats">): boolean {
  if (message.role !== "assistant" || message.status === "streaming") return false;
  const reason = message.stats?.finishReason;
  if (reason === "aborted") return false;
  const content = message.content ?? "";
  if (!content.trim()) return false;
  if (isOutputLimitFinish(reason)) return true;
  if (reason === UNTERMINATED_FINISH) return endsMidFile(content);
  return false;
}

/** How much of the cut-off reply is shown to the model again: enough to carry on, not the whole 40 KB file. */
export const CONTINUATION_TAIL_CHARS = 8_000;

/** The request is not repeated more than this many times for one reply (each one is a paid model call). */
export const MAX_AUTO_CONTINUES = 4;

/** A continuation that adds less than this has not made progress; the loop stops instead of paying for nothing. */
export const MIN_CONTINUATION_GROWTH = 40;

/**
 * The messages to send when a reply has to be carried on. The end of the cut-off reply and a short instruction are
 * appended to the user's own request (one user message, so roles still alternate for strict providers and nothing
 * is slimmed away), instead of being sent as a second user message holding the whole partial reply.
 */
export function buildContinuationThread(parentThread: Message[], partial: string, chatId: string): Message[] {
  const tail = partial.length > CONTINUATION_TAIL_CHARS ? `…[earlier part omitted]\n${partial.slice(-CONTINUATION_TAIL_CHARS)}` : partial;
  const note = [
    "[Your previous reply to the request above was cut off before it was finished. This is how it ended:]",
    "---",
    tail,
    "---",
    "Continue from exactly where it stopped. Write ONLY what is missing, beginning with the very next character. Do not repeat anything shown above, do not start over, and do not introduce yourself. If it stopped inside a code block, carry on inside that same file without opening a new code block, and finish the file completely.",
  ].join("\n");
  const last = parentThread[parentThread.length - 1];
  if (last && last.role === "user") {
    return [...parentThread.slice(0, -1), { ...last, content: `${last.content}\n\n${note}` }];
  }
  return [
    ...parentThread,
    { id: uid("msg"), chatId, role: "user", content: note, parentId: last?.id ?? null, attachments: [], createdAt: Date.now() },
  ];
}
