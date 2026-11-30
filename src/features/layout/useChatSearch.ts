/**
 * Phase 11.4: Honest `ilike` Conversation & Message Search (`useChatSearch.ts`).
 *
 * Replaces subsequence `fuzzyScore` (which matched scattered letters across
 * unrelated conversations) with:
 * 1. Server-side PostgreSQL `ilike` search (`/api/conversations?q=...`) across
 *    `conversations.title` and `messages.content` when cloud DB is active.
 * 2. Strict normalized substring (`ilike`) matching over local cache rows when
 *    offline/guest — returning `[]` honestly when nothing genuinely matches.
 */

import * as React from "react";
import { db } from "@/db";
import { searchCloudConversationsIlike, type CloudSearchHit } from "@/lib/cloudDb";
import { stripFollowUpSuggestions } from "@/lib/followUpSuggestions";
import { normalizeSearchText } from "@/lib/fuzzy";
import type { Chat, Message } from "@/lib/types";
import { useChatsStore } from "@/stores/chats";

export interface SearchHit {
  message: Message;
  chat: Chat;
  /** Higher is more relevant; hits are ranked by (score, recency). */
  score: number;
}

export interface SearchGroup {
  chat: Chat;
  hits: SearchHit[];
}

/**
 * Honest case-insensitive & Persian-normalized `ilike` substring scorer.
 * NEVER matches scattered single characters; every whitespace-separated query
 * token must appear as a contiguous substring in `target`.
 */
export function honestIlikeScore(query: string, target: string): number {
  const normQuery = normalizeSearchText(query).trim();
  const normTarget = normalizeSearchText(target);
  if (!normQuery || !normTarget) return 0;

  if (normTarget === normQuery) return 100;
  const directIdx = normTarget.indexOf(normQuery);
  if (directIdx !== -1) {
    return directIdx === 0 ? 95 : 85;
  }

  // Multi-word query: require EVERY query word to appear contiguously (`AND ilike`)
  const tokens = normQuery.split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && tokens.every((tok) => normTarget.includes(tok))) {
    return 75;
  }

  return 0;
}

export function snippet(
  content: string,
  query: string,
): { before: string; match: string; after: string } {
  content = stripFollowUpSuggestions(content);
  const needle = query.trim();
  if (!needle) {
    return { before: content.slice(0, 120), match: "", after: content.length > 120 ? "…" : "" };
  }
  const index = content.toLowerCase().indexOf(needle.toLowerCase());
  if (index === -1) {
    // Try normalized index (e.g. Arabic vs Persian ک/ی)
    const normContent = normalizeSearchText(content);
    const normNeedle = normalizeSearchText(needle);
    const normIdx = normContent.indexOf(normNeedle);
    if (normIdx === -1) {
      return { before: content.slice(0, 120), match: "", after: content.length > 120 ? "…" : "" };
    }
    const start = Math.max(0, normIdx - 48);
    const end = Math.min(content.length, normIdx + normNeedle.length + 72);
    return {
      before: `${start > 0 ? "…" : ""}${content.slice(start, normIdx)}`,
      match: content.slice(normIdx, normIdx + normNeedle.length),
      after: `${content.slice(normIdx + normNeedle.length, end)}${end < content.length ? "…" : ""}`,
    };
  }
  const start = Math.max(0, index - 48);
  const end = Math.min(content.length, index + needle.length + 72);
  return {
    before: `${start > 0 ? "…" : ""}${content.slice(start, index)}`,
    match: content.slice(index, index + needle.length),
    after: `${content.slice(index + needle.length, end)}${end < content.length ? "…" : ""}`,
  };
}

export function useChatSearch(query: string, enabled: boolean, limit = 80) {
  const chats = useChatsStore((s) => s.chats);
  const [allMessages, setAllMessages] = React.useState<Message[]>([]);
  const [loaded, setLoaded] = React.useState(false);
  const [cloudHits, setCloudHits] = React.useState<CloudSearchHit[] | null>(null);
  const [cloudLoading, setCloudLoading] = React.useState(false);

  React.useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setLoaded(false);
    db.messages
      .toArray()
      .then((rows) => {
        if (!cancelled) {
          setAllMessages(rows);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  // Query PostgreSQL `ilike` endpoint (debounced 180ms) when cloud DB is active
  React.useEffect(() => {
    const trimmed = query.trim();
    if (!enabled || !trimmed) {
      setCloudHits(null);
      setCloudLoading(false);
      return undefined;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      setCloudLoading(true);
      void searchCloudConversationsIlike(trimmed, limit)
        .then((res) => {
          if (!cancelled) setCloudHits(res);
        })
        .finally(() => {
          if (!cancelled) setCloudLoading(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, enabled, limit]);

  const loading = enabled && (!loaded || cloudLoading);

  const results = React.useMemo<SearchHit[]>(() => {
    const needle = query.trim();
    if (!needle) return [];

    // When PostgreSQL cloud `ilike` returned authoritative results, map them directly
    if (cloudHits !== null) {
      return cloudHits.map((hit) => {
        const syntheticMessage: Message =
          hit.message ?? {
            id: `title-${hit.chat.id}`,
            chatId: hit.chat.id,
            role: "user",
            content: hit.chat.title,
            parentId: null,
            attachments: [],
            createdAt: hit.chat.updatedAt,
          };
        return {
          chat: hit.chat,
          message: syntheticMessage,
          score: hit.matchedIn === "both" ? 98 : hit.matchedIn === "title" ? 90 : 85,
        };
      });
    }

    // Strict local `ilike` fallback (zero fake subsequence matches!)
    const chatMap = new Map(chats.map((chat) => [chat.id, chat]));
    const hits: SearchHit[] = [];
    const matchedChatIds = new Set<string>();

    for (const message of allMessages) {
      const content = stripFollowUpSuggestions(message.content).trim();
      if (!content) continue;
      const chat = chatMap.get(message.chatId);
      if (!chat) continue;
      const contentScore = honestIlikeScore(needle, content);
      if (contentScore <= 0) continue;
      matchedChatIds.add(chat.id);
      hits.push({ message, chat, score: contentScore });
    }

    // Include conversations whose title matches `ilike` even if no message body matched
    for (const chat of chats) {
      if (matchedChatIds.has(chat.id)) continue;
      const titleScore = honestIlikeScore(needle, chat.title || "");
      if (titleScore <= 0) continue;
      hits.push({
        chat,
        score: titleScore,
        message: {
          id: `title-${chat.id}`,
          chatId: chat.id,
          role: "user",
          content: chat.title,
          parentId: null,
          attachments: [],
          createdAt: chat.updatedAt,
        },
      });
    }

    return hits
      .sort((a, b) => b.score - a.score || b.message.createdAt - a.message.createdAt)
      .slice(0, limit);
  }, [allMessages, chats, cloudHits, limit, query]);

  const groups = React.useMemo<SearchGroup[]>(() => {
    const map = new Map<string, SearchGroup>();
    for (const hit of results) {
      const group = map.get(hit.chat.id);
      if (group) group.hits.push(hit);
      else map.set(hit.chat.id, { chat: hit.chat, hits: [hit] });
    }
    return [...map.values()];
  }, [results]);

  return { results, groups, loading };
}
