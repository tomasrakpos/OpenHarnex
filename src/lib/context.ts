/**
 * What the model is shown about the conversation and the project, rebuilt from the message thread on every
 * request. Pure functions: the chats store calls them, the tests exercise them directly.
 *
 * What went wrong before, and what this does about it:
 *  - The project could be sent three times (system prompt, an old assistant message, the pinned snapshot) and the
 *    copies could disagree. Now there is one snapshot, taken from the thread being answered.
 *  - A big project was cut at 22 KB and later files were dropped without a word. Now every file is accounted for:
 *    shown in full, or listed as an outline when the budget is tight.
 *  - History was cut to the last 15 messages with no trace, so the model forgot what had been built. Now the whole
 *    history stays while it fits, and a short deterministic "project history" (what was asked, which files each
 *    answer touched) always travels with the snapshot. No model call is needed for any of it.
 *  - One message over 32,000 characters is refused by the site's server. Snapshots are split below that.
 */
import { endsInsideCodeFence } from "@/lib/codeCompleteness";
import { extractProjectFiles } from "@/lib/codefiles";
import type { ChatMessageInput, VirtualFile } from "@/lib/types";

/** A single message stays below this (the server refuses 32,000). */
export const MESSAGE_SOFT_LIMIT = 28_000;
export const DEFAULT_TOTAL_BUDGET = 110_000;
export const MIN_TOTAL_BUDGET = 24_000;
/** The site's server refuses more than 120 messages; stay well below. */
export const MAX_HISTORY_MESSAGES = 60;
export const SNAPSHOT_HEADER = "=== CURRENT ACTIVE CODE STATE ===";
export const HISTORY_HEADER = "=== PROJECT HISTORY (oldest first) ===";

const CHARS_PER_TOKEN = 3.2;
/** Room kept free for the answer and for the system prompt the server adds. */
const RESERVED_TOKENS = 28_000;

export interface ContextBudget {
  /** Characters the conversation (without the system prompt) may use. */
  total: number;
  /** Characters the project snapshot may use. */
  snapshot: number;
}

/**
 * How much to send. A model that tells us its window gets a budget that fits it (a small free model is not handed
 * 110,000 characters it cannot read); an unknown model gets the usual one.
 */
export function contextBudget(contextWindowTokens?: number): ContextBudget {
  const known = typeof contextWindowTokens === "number" && Number.isFinite(contextWindowTokens) && contextWindowTokens > 0;
  const fromWindow = known ? Math.floor((contextWindowTokens! - RESERVED_TOKENS) * CHARS_PER_TOKEN) : DEFAULT_TOTAL_BUDGET;
  const total = Math.max(MIN_TOTAL_BUDGET, Math.min(DEFAULT_TOTAL_BUDGET, fromWindow));
  const snapshot = Math.max(16_000, Math.min(48_000, Math.floor(total * 0.5)));
  return { total, snapshot };
}

/* ------------------------------------------------------------------ */
/* Project history                                                      */
/* ------------------------------------------------------------------ */

interface Turn {
  role: string;
  content: string;
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * A short, deterministic record of the conversation: each earlier request, in order, and which files the answer to
 * it produced. It is what lets a model that was switched in halfway (or that lost the early turns to the size
 * budget) still know what was asked and built. The current request is not part of it.
 */
export function buildProjectHistory(thread: readonly Turn[], maxEntries = 12): string {
  const turns = thread.filter((turn) => turn.role === "user" || turn.role === "assistant");
  // The last user message is the request being answered now.
  let lastUser = -1;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    if (turns[i]!.role === "user") {
      lastUser = i;
      break;
    }
  }
  const entries: string[] = [];
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i]!;
    if (turn.role !== "user" || i === lastUser) continue;
    const reply = turns[i + 1]?.role === "assistant" ? turns[i + 1]! : undefined;
    const files = reply ? extractProjectFiles(reply.content).map((file) => file.path) : [];
    let outcome: string;
    if (!reply || !reply.content.trim()) outcome = "no answer yet";
    else if (files.length > 0) outcome = `wrote ${[...new Set(files)].join(", ")}`;
    else outcome = "answered in text";
    entries.push(`"${oneLine(turn.content, 140)}" → ${outcome}`);
  }
  if (entries.length === 0) return "";
  const numbered = entries.map((entry, index) => `${index + 1}. ${entry}`);
  if (numbered.length <= maxEntries) return [HISTORY_HEADER, ...numbered].join("\n");
  // Too long to list: keep the FIRST request (what this project is for) and the most recent ones.
  const recent = numbered.slice(-(maxEntries - 1));
  const skipped = numbered.length - 1 - recent.length;
  return [HISTORY_HEADER, numbered[0]!, `(${skipped} requests in between not listed)`, ...recent].join("\n");
}

/* ------------------------------------------------------------------ */
/* Project snapshot                                                     */
/* ------------------------------------------------------------------ */

function fileBlock(file: VirtualFile): string {
  return `\`\`\`${file.language || "text"} ${file.path}\n${file.content}\n\`\`\``;
}

function outlineBlock(file: VirtualFile): string {
  const lines = file.content.split("\n");
  // Bounded by characters as well: a minified file is one enormous line.
  const head = lines.slice(0, 12).join("\n").slice(0, 600);
  return `\`\`\`${file.language || "text"} ${file.path} (outline: start of a ${lines.length}-line, ${file.content.length}-character file)\n${head}\n\`\`\``;
}

export interface SnapshotOptions {
  /** Characters the file contents may use. */
  budget: number;
  /** Paths the last answer touched: shown first, in full. */
  recent?: ReadonlySet<string>;
  /** The user's latest request: a file it names is shown in full. */
  request?: string;
  /** Output of `buildProjectHistory`, kept right under the header. */
  history?: string;
}

/**
 * Which files are shown in full first when the budget cannot hold them all: the ones the last answer touched and the
 * ones the request names (those are what gets edited), then the entry file, then the rest.
 */
function entryRank(file: VirtualFile, index: number, options: SnapshotOptions): number {
  const name = file.path.split("/").pop()?.toLowerCase() ?? file.path.toLowerCase();
  if (options.recent?.has(file.path)) return 0;
  if (options.request && options.request.toLowerCase().includes(name)) return 0;
  if (index === 0 && /^(index\.html?|app\.(tsx|jsx)|main\.(tsx|jsx|ts|js))$/.test(name)) return 1;
  return 2;
}

/**
 * The text that tells the model what the project currently contains. Every file is accounted for. Files are shown
 * in full in order of importance until the budget is used; the rest appear as outlines marked unchanged, never as
 * silently missing files and never cut off mid-file without saying so.
 */
export function buildProjectSnapshotText(files: readonly VirtualFile[], options: SnapshotOptions): string | null {
  if (files.length === 0) return null;
  const fileList = files.map((file) => file.path).join(", ");
  const tree = files.map((file) => `  - ${file.path}`).join("\n");
  const header = [
    `${SNAPSHOT_HEADER} [CURRENT CODE STATE]`,
    `File(s): ${fileList}`,
    "Project File Tree:",
    tree,
    "Instruction: Apply the requested modifications incrementally. DO NOT rewrite from scratch unless explicitly requested.",
    "دستورالعمل توسعه تدریجی: این پروژه در حال توسعه تدریجی است؛ کدهای موجود را حفظ کرده و تنها تغییرات درخواستی را روی فایل‌ها اعمال کن.",
  ];
  if (options.history) header.push("", options.history);
  header.push("");

  const ranked = files
    .map((file, index) => ({ file, rank: entryRank(file, index, options), index }))
    .sort((a, b) => a.rank - b.rank || a.file.content.length - b.file.content.length || a.index - b.index);

  let used = 0;
  const shownFull = new Set<string>();
  for (const { file } of ranked) {
    const cost = file.content.length + 40;
    // The most important file is always shown in full; the others only while they fit.
    if (shownFull.size === 0 || used + cost <= options.budget) {
      shownFull.add(file.path);
      used += cost;
    }
  }
  const blocks = files.map((file) => (shownFull.has(file.path) ? fileBlock(file) : outlineBlock(file)));
  const outlined = files.filter((file) => !shownFull.has(file.path));
  const note =
    outlined.length > 0
      ? `\nNote: ${outlined.map((file) => file.path).join(", ")} ${outlined.length === 1 ? "is" : "are"} shown as an outline only. ${outlined.length === 1 ? "It exists" : "They exist"} in full and ${outlined.length === 1 ? "is" : "are"} unchanged: do not rewrite ${outlined.length === 1 ? "it" : "them"} unless the request needs it.`
      : "";
  return `${header.join("\n")}${blocks.join("\n\n")}${note}`;
}

/**
 * Cuts a long text into messages that are each below `limit`, at line boundaries. A code block that has to be
 * split is closed at the end of one part and reopened at the start of the next, so no part is left with a dangling
 * fence.
 */
export function splitForMessageCap(text: string, limit = MESSAGE_SOFT_LIMIT): string[] {
  if (text.length <= limit) return [text];
  const lines = text.split("\n");
  const parts: string[] = [];
  let current: string[] = [];
  let size = 0;
  let openFence: string | null = null;

  const flush = () => {
    if (current.length === 0) return;
    parts.push(current.join("\n"));
    current = [];
    size = 0;
  };

  for (let line of lines) {
    // A single line longer than the limit (minified code) is cut hard.
    while (line.length > limit - 400) {
      if (size > 0) flush();
      current.push(line.slice(0, limit - 400));
      size = limit - 400;
      line = line.slice(limit - 400);
      flush();
    }
    const addition = line.length + 1;
    const reserve = openFence ? 6 : 0;
    if (size + addition + reserve > limit && size > 0) {
      if (openFence) current.push("```");
      flush();
      if (openFence) {
        current.push(`${openFence} (continued)`);
        size = current[0]!.length + 1;
      }
    }
    current.push(line);
    size += addition;
    const fence = /^```(.*)$/.exec(line);
    if (fence) openFence = openFence ? null : line;
  }
  flush();
  return parts.length > 0 ? parts : [text];
}

/** Text of the most recent assistant turns' files: which paths the last answer touched. */
export function pathsTouchedByLastAnswer(thread: readonly Turn[]): Set<string> {
  for (let i = thread.length - 1; i >= 0; i -= 1) {
    const turn = thread[i]!;
    if (turn.role !== "assistant" || !turn.content.trim()) continue;
    const files = extractProjectFiles(turn.content);
    if (files.length > 0) return new Set(files.map((file) => file.path));
  }
  return new Set();
}

/* ------------------------------------------------------------------ */
/* Old code in the history                                              */
/* ------------------------------------------------------------------ */

const FENCED_BLOCK_RE = /```[^\n]*\n[\s\S]*?```/g;
const SLIM_BLOCK_MIN = 800;
const PLACEHOLDER = "…[code omitted here — the current version of the project is in the snapshot message below]";

/**
 * Replaces big code blocks in an OLD assistant message with a placeholder (the project is sent once, in the
 * snapshot). Handles a reply that was cut off inside its last block too: that unfinished tail is code as well.
 */
export function slimAssistantCodeBlocks(content: string): string {
  let out = content.replace(FENCED_BLOCK_RE, (block) => {
    if (block.length <= SLIM_BLOCK_MIN) return block;
    const info = /^```([^\n`]*)/.exec(block)?.[1]?.trim() ?? "";
    return `\`\`\`${info}\n${PLACEHOLDER}\n\`\`\``;
  });
  if (endsInsideCodeFence(out)) {
    const at = out.lastIndexOf("```");
    const tail = out.slice(at);
    if (tail.length > SLIM_BLOCK_MIN) {
      const info = /^```([^\n`]*)/.exec(tail)?.[1]?.trim() ?? "";
      out = `${out.slice(0, at)}\`\`\`${info}\n${PLACEHOLDER}\n\`\`\``;
    }
  }
  return out;
}

/** Re-exported for the store. */
export type { ChatMessageInput };
