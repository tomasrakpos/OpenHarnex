// Regression — the visible thread must resume at the *reply*, not the question.
//
// Reported symptom: the model answered ("درخواستتان را بفرستید تا اجرا کنم"),
// the text was on screen, and a couple of seconds later it became invisible with
// no error at all. The message was never deleted: the conversation's `currentLeafId`
// was pointed at the user's question, so `activeThread` (root → leaf) stopped one
// node early and the reply was simply not in the thread that gets rendered.
//
// Root cause, proven by the live rows: cloud hydration picked the leaf as
// `messages[messages.length - 1].id`. Cloud messages are ordered by `created_at`,
// and the assistant placeholder is inserted BEFORE the user row (it waits for
// `upsertCloudConversation`, the user row does not), so the last row is always the
// question. `resumeLeaf` now derives the leaf from the tree instead.
import { describe, expect, it } from "vitest";
import { buildThread, resumeLeaf } from "@/lib/branching";
import { activeThread } from "@/stores/chats";
import type { Message } from "@/lib/types";

const at = (iso: string) => Date.parse(iso);

function msg(over: Partial<Message> & Pick<Message, "id" | "role" | "createdAt">): Message {
  return {
    chatId: "chat-1",
    content: "",
    parentId: null,
    attachments: [],
    status: "completed",
    ...over,
  } as Message;
}

// The real shape of the failing exchange, in the order the cloud returns it.
const user = msg({ id: "user-1", role: "user", content: "دروود", createdAt: at("2026-12-03T15:39:20.011Z") });
const assistant = msg({
  id: "asst-1",
  role: "assistant",
  content: "درخواستتان را بفرستید تا اجرا کنم.",
  parentId: "user-1",
  createdAt: at("2026-12-03T15:39:19.979Z"),
});

describe("resumeLeaf picks the reply, whatever the row order", () => {
  it("returns the assistant reply when the cloud lists the user row last", () => {
    // assistant first in array order, question last — the case that broke.
    expect(resumeLeaf([assistant, user])).toBe("asst-1");
  });

  it("also works with the natural order (user first)", () => {
    expect(resumeLeaf([user, assistant])).toBe("asst-1");
  });

  it("the old `last element` rule really did cut the reply out of the thread", () => {
    const cloudOrdered = [assistant, user];
    const brokenLeaf = cloudOrdered[cloudOrdered.length - 1]!.id;
    expect(buildThread(cloudOrdered, brokenLeaf).map((m) => m.id)).toEqual(["user-1"]);
    expect(buildThread(cloudOrdered, resumeLeaf(cloudOrdered)).map((m) => m.id)).toEqual(["user-1", "asst-1"]);
  });

  it("keeps following the newest branch when siblings exist", () => {
    const regen = msg({
      id: "asst-2",
      role: "assistant",
      content: "پاسخ دوم",
      parentId: "user-1",
      createdAt: at("2026-12-03T15:41:00.000Z"),
    });
    expect(resumeLeaf([assistant, user, regen])).toBe("asst-2");
  });

  it("prefers a terminal node descending from the previous leaf", () => {
    const older = msg({ id: "user-0", role: "user", content: "old", createdAt: at("2026-12-03T10:00:00.000Z") });
    const olderReply = msg({
      id: "asst-0",
      role: "assistant",
      content: "old reply",
      parentId: "user-0",
      createdAt: at("2026-12-03T10:00:01.000Z"),
    });
    expect(resumeLeaf([older, olderReply, assistant, user], "asst-0")).toBe("asst-0");
    expect(resumeLeaf([older, olderReply, assistant, user], "asst-1")).toBe("asst-1");
  });

  it("falls back to the previous leaf for an empty conversation", () => {
    expect(resumeLeaf([], "asst-1")).toBe("asst-1");
    expect(resumeLeaf([])).toBeNull();
  });

  it("never returns a node that already has children", () => {
    const leaf = resumeLeaf([user, assistant]);
    expect(leaf).not.toBe("user-1");
    expect(buildThread([user, assistant], leaf).length).toBe(2);
  });
});

// The trigger, end to end: after every successful reply the store calls
// `useAuthStore.refresh()` to update the credit gauge, which calls
// `hydrateUserData()`. That function used to set `currentLeafId` to the last cloud
// row — the question — so the reply that had just finished disappeared a few
// seconds later, with no error and nothing deleted.
describe("credit refresh after a reply keeps the reply on screen", () => {
  it("a hydration pass during the post-reply refresh resumes at the reply", () => {
    const cloudRows = [assistant, user]; // cloud order: created_at asc
    const leaf = resumeLeaf(cloudRows);
    const thread = buildThread(cloudRows, leaf);
    expect(thread.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(thread[1]!.content).toContain("درخواستتان");
  });
});

describe("hydration does not regress to a shorter local copy", () => {
  it("keeps the previous leaf when the cloud has not received it yet", () => {
    // Local copy already has the reply; the cloud fetch is still missing it.
    expect(resumeLeaf([user], "asst-1")).toBe("asst-1");
  });
});

// The render path is the last line of defence. `chat.currentLeafId` can be
// overwritten by any writer — cloud hydration, the account-sync engine (replaces
// the whole chat row every 60s, on focus and on visibility change), an older
// build, or another device. Even with a stale leaf on the chat, the reply must
// stay rendered.
describe("activeThread ignores a stale leaf written by another actor", () => {
  it("renders the reply even when the chat row points at the question", () => {
    const chat = { id: "chat-1", currentLeafId: "user-1" } as Parameters<typeof activeThread>[1];
    const thread = activeThread([assistant, user], chat);
    expect(thread.map((m) => m.id)).toEqual(["user-1", "asst-1"]);
  });

  it("still honours an intentional branch switch to an older terminal node", () => {
    const olderReply = msg({
      id: "asst-0",
      role: "assistant",
      content: "old reply",
      parentId: "user-1",
      createdAt: at("2026-12-03T15:38:00.000Z"),
    });
    const chat = { id: "chat-1", currentLeafId: "asst-0" } as Parameters<typeof activeThread>[1];
    expect(activeThread([assistant, user, olderReply], chat).map((m) => m.id)).toEqual(["user-1", "asst-0"]);
  });
});
