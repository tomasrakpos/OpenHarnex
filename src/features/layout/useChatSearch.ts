// layout feature: useChatSearch; change its UI/flow here and keep related state/API calls in sync.
import * as React from "react";
import { db } from "@/db";
import type { Chat, Message } from "@/lib/types";
import { stripFollowUpSuggestions } from "@/lib/followUpSuggestions";
import { FUZZY_MIN_SCORE, fuzzyScore } from "@/lib/fuzzy";
import { useChatsStore } from "@/stores/chats";

/**
 * Chat/message full-text search shared by the search dialog and the inline
 * navbar search. Messages are read once per activation and filtered in memory;
 * the chat map comes from the live store so renamed/removed chats stay correct.
 */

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

export function snippet(
  content: string,
  query: string,
): { before: string; match: string; after: string } {
  content = stripFollowUpSuggestions(content);
  const index = content.toLowerCase().indexOf(query.toLowerCase());
  if (index === -1) {
    return { before: content.slice(0, 120), match: "", after: content.length > 120 ? "…" : "" };
  }
  const start = Math.max(0, index - 48);
  const end = Math.min(content.length, index + query.length + 72);
  return {
    before: `${start > 0 ? "…" : ""}${content.slice(start, index)}`,
    match: content.slice(index, index + query.length),
    after: `${content.slice(index + query.length, end)}${end < content.length ? "…" : ""}`,
  };
}

export function useChatSearch(query: string, enabled: boolean, limit = 80) {
  const chats = useChatsStore((s) => s.chats);
  const [allMessages, setAllMessages] = React.useState<Message[]>([]);
  const [loaded, setLoaded] = React.useState(false);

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

  const loading = enabled && !loaded;

  const results = React.useMemo<SearchHit[]>(() => {
    const needle = query.trim();
    if (!needle) return [];
    const chatMap = new Map(chats.map((chat) => [chat.id, chat]));
    const hits: SearchHit[] = [];
    for (const message of allMessages) {
      const content = stripFollowUpSuggestions(message.content).trim();
      if (!content) continue; // junk/empty rows never render
      const chat = chatMap.get(message.chatId);
      if (!chat) continue;
      const contentScore = fuzzyScore(needle, content);
      const titleScore = fuzzyScore(needle, chat.title || "");
      // A title match promotes the whole chat's messages (weighted), so a
      // search for "landing page" surfaces the "Landing page redesign" thread.
      const score = Math.max(contentScore, titleScore > 0 ? Math.round(titleScore * 0.85) : 0);
      if (score < FUZZY_MIN_SCORE) continue;
      hits.push({ message, chat, score });
    }
    return hits
      .sort((a, b) => b.score - a.score || b.message.createdAt - a.message.createdAt)
      .slice(0, limit);
  }, [allMessages, chats, limit, query]);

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
