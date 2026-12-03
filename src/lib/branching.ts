// Shared logic branching; change this helper here and update callers if its contract changes.
import type { Message } from "@/lib/types";

export function groupChildren(messages: Message[]): Map<string | null, Message[]> {
  const map = new Map<string | null, Message[]>();
  const sorted = [...messages].sort((a, b) => a.createdAt - b.createdAt);
  for (const message of sorted) {
    const key = message.parentId ?? null;
    const list = map.get(key) ?? [];
    list.push(message);
    map.set(key, list);
  }
  return map;
}

/** Root → leaf path, following parent pointers. Returns [] when the leaf is unknown. */
export function buildThread(messages: Message[], leafId: string | null): Message[] {
  if (!leafId) return [];
  const byId = new Map(messages.map((m) => [m.id, m]));
  const path: Message[] = [];
  let cursor = byId.get(leafId);
  const seen = new Set<string>();
  while (cursor) {
    if (seen.has(cursor.id)) break;
    seen.add(cursor.id);
    path.push(cursor);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return path.reverse();
}

export function childrenOf(messages: Message[], message: Message): Message[] {
  return messages
    .filter((m) => m.parentId === message.parentId && m.role === message.role && m.id !== message.id)
    .sort((a, b) => a.createdAt - b.createdAt);
}

export function branchInfo(messages: Message[], message: Message): { index: number; total: number; siblings: Message[] } {
  const siblings = messages
    .filter((m) => m.parentId === message.parentId && m.role === message.role)
    .sort((a, b) => a.createdAt - b.createdAt);
  const index = siblings.findIndex((m) => m.id === message.id);
  return { index: index === -1 ? 0 : index, total: siblings.length, siblings };
}

/** Deepest most-recent descendant of a message (the visible tip of that branch). */
export function deepestLeaf(messages: Message[], messageId: string): string {
  const map = groupChildren(messages);
  let cursor = messageId;
  const seen = new Set<string>();
  for (;;) {
    if (seen.has(cursor)) return cursor;
    seen.add(cursor);
    const kids = map.get(cursor);
    if (!kids || kids.length === 0) return cursor;
    const next = kids[kids.length - 1];
    if (!next) return cursor;
    cursor = next.id;
  }
}

/**
 * Picks the leaf to resume a conversation at, using the message tree instead of
 * array order.
 *
 * Why this matters: the cloud returns messages ordered by `created_at`, and the
 * assistant row is inserted when streaming starts — a few milliseconds BEFORE the
 * user row, whose insert happens after `upsertCloudConversation` resolves. So the
 * *last* row of a conversation is the user's question, and taking
 * `messages[messages.length - 1].id` as the leaf cut the visible thread at the
 * question: the reply that the model had already produced vanished from the
 * screen a second or two after it was shown, with no error at all.
 *
 * The real leaf is the deepest message that nothing points at (preferring the
 * newest branch), which is exactly `lastLeaf`, and can never be a message that
 * already has children.
 */
export function resumeLeaf(messages: Message[], previousLeafId?: string | null): string | null {
  if (messages.length === 0) return previousLeafId ?? null;
  const childParents = new Set(messages.map((m) => m.parentId).filter((id): id is string => Boolean(id)));
  const terminals = messages.filter((m) => !childParents.has(m.id));
  // A conversation always has at least one terminal node; fall back to the
  // previous leaf when the data is mid-write and inconsistent.
  if (terminals.length === 0) return previousLeafId ?? lastLeaf(messages);
  // The local copy can be ahead of the cloud (the reply exists locally, the cloud
  // row has not landed yet). Keep the richer leaf rather than regressing to the
  // question; the caller validates the result against the merged message set.
  if (previousLeafId && !messages.some((m) => m.id === previousLeafId)) return previousLeafId;
  // Prefer a terminal node that descends from the previous leaf, so a reload in
  // the middle of a conversation does not jump to an unrelated branch.
  if (previousLeafId) {
    const byId = new Map(messages.map((m) => [m.id, m]));
    for (const terminal of [...terminals].sort((a, b) => a.createdAt - b.createdAt).reverse()) {
      let cursor: Message | undefined = terminal;
      const seen = new Set<string>();
      while (cursor && !seen.has(cursor.id)) {
        if (cursor.id === previousLeafId) return terminal.id;
        seen.add(cursor.id);
        cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
      }
    }
  }
  // Otherwise the newest terminal node (assistant replies are created after their
  // prompt in local time, even when the cloud order disagrees).
  return [...terminals].sort((a, b) => a.createdAt - b.createdAt)[terminals.length - 1]!.id;
}

export function lastLeaf(messages: Message[]): string | null {
  if (messages.length === 0) return null;
  const map = groupChildren(messages);
  const roots = map.get(null) ?? [];
  const root = roots[roots.length - 1];
  if (!root) return null;
  return deepestLeaf(messages, root.id);
}

export function visibleAttachments(message: Message): string[] {
  return message.attachments ?? [];
}
