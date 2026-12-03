/**
 * Interrupted-stream recovery.
 *
 * Assistant messages persisted without `stats` never reached a stream's final
 * write — they were interrupted by a refresh, a closed tab or a dropped
 * network connection before the reply finished. Flag them so the UI renders
 * an interrupted notice with a retry option instead of a silent empty bubble
 * or an unexplained truncated reply.
 *
 * A progressive flush (see the chats store) keeps persisting the partial text
 * DURING streaming, so the flagged message still shows everything generated
 * up to the interruption point.
 */
import { db } from "@/db";
import type { ErrorKind, Message } from "@/lib/types";

/**
 * True when a message carries a real, finished body. Older builds persisted
 * completed replies without ever updating `status`, so the row (and the local
 * row hydrated from it) stays `"streaming"` even though the text is complete and
 * `stats` was written. Such a reply must be shown as-is, not relabelled as an
 * interruption: the user saw it, so pretending it was cut is a lie.
 */
function isDeliveredReply(message: Message): boolean {
  return (
    message.role === "assistant" &&
    Boolean(message.stats) &&
    message.status !== "interrupted" &&
    (message.content ?? "").trim().length > 0
  );
}

export async function flagInterruptedMessages(
  messages: Message[],
  activeAssistantId?: string | null,
): Promise<Message[]> {
  let dirty = false;
  const flagged = messages.map((message) => {
    if (isDeliveredReply(message)) {
      if (message.status === "streaming") {
        dirty = true;
        return { ...message, status: "completed" as const };
      }
      return message;
    }
    if (
      message.role === "assistant" &&
      (!message.stats || message.status === "streaming" || message.status === "interrupted") &&
      !message.error &&
      message.id !== activeAssistantId
    ) {
      dirty = true;
      return {
        ...message,
        status: "interrupted" as const,
        error: { kind: "unknown" as ErrorKind, message: "error.interrupted" },
      };
    }
    return message;
  });
  if (dirty) {
    const changed = flagged.filter((m, i) => m !== messages[i]);
    void Promise.all(changed.map((m) => db.messages.put(m).catch(() => undefined)));
  }
  return flagged;
}
