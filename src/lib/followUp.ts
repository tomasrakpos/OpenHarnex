/**
 * Is this request an EDIT of a project that already exists ("add a chat room", "this page is blank, fix it",
 * "make the button green")? Shared by the edge functions and the browser; dependency-free apart from the intent
 * router.
 *
 * Why it matters: the design skills (several thousand tokens of "make it beautiful, restyle, add effects") belong
 * to the FIRST build. Sent again with "fix the blank page" they pull a model towards redesigning the whole page,
 * which is a long answer, which is the answer that runs out of room and ends up blank. An edit only needs the
 * lean core rules and the project itself.
 */
import { classifyBuildIntent } from "./buildIntent";

interface Turn {
  role: string;
  content: unknown;
}

/** The header of the pinned project snapshot the browser puts in the user's last message. */
const SNAPSHOT_MARKER = "=== CURRENT ACTIVE CODE STATE ===";
const SNAPSHOT_JOIN = "\n\n---\n\n";
const CONTINUATION_MARKER = "[Your previous reply to the request above was cut off";

/** A code fence whose first line names a file: ```html index.html */
const FILE_FENCE_RE = /```[a-z0-9_+-]*[ \t]+[^\n`]*?[\w./-]+\.[a-z0-9]+/i;

/** Wants something brand new, not a change to what is there. */
const FRESH_START_RE =
  /\b(?:from\s+scratch|start\s+(?:over|again|fresh)|brand[\s-]+new|completely\s+new|(?:a\s+)?(?:new|another|different)\s+(?:site|website|web\s*page|page|project|app|game|landing|design)|redesign\s+(?:everything|the\s+whole|it\s+all)|rebuild\s+(?:everything|the\s+whole|it\s+all))\b|از\s*صفر|از\s*اول|سایت\s*جدید|وب\s*سایت\s*جدید|پروژه\s*جدید|بازی\s*جدید|صفحه\s*جدید|طراحی\s*جدید|یه\s*(?:سایت|بازی|پروژه)\s*دیگه|یک\s*(?:سایت|بازی|پروژه)\s*دیگر/i;

/** "add a new section", "اضافه کن یه صفحه جدید": a new part of the existing project, not a new project. */
const ADD_TO_EXISTING_RE = /\b(?:add|insert|include|append|put)\b[^.\n]{0,40}\b(?:new|another)\b|اضافه[^.\n]{0,30}جدید/i;

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === "object" && "text" in part && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
      .join("\n");
  }
  return "";
}

/**
 * What the user typed in their last message, without the project snapshot the app pinned in front of it and
 * without the "your reply was cut off" note it may have appended.
 */
export function latestUserRequest(messages: readonly Turn[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const turn = messages[i];
    if (!turn || turn.role !== "user") continue;
    let text = textOf(turn.content);
    if (text.trimStart().startsWith(SNAPSHOT_MARKER)) {
      const at = text.lastIndexOf(SNAPSHOT_JOIN);
      if (at >= 0) text = text.slice(at + SNAPSHOT_JOIN.length);
    }
    const cut = text.indexOf(CONTINUATION_MARKER);
    if (cut >= 0) text = text.slice(0, cut);
    return text.trim();
  }
  return "";
}

/** Does the conversation already contain a project (files written earlier, or the pinned snapshot)? */
export function conversationHasProject(messages: readonly Turn[]): boolean {
  for (const turn of messages) {
    if (turn.role === "system") continue;
    const text = textOf(turn.content);
    if (turn.role === "user" && text.includes(SNAPSHOT_MARKER)) return true;
    if (turn.role === "assistant" && (FILE_FENCE_RE.test(text) || /<!doctype html/i.test(text))) return true;
  }
  return false;
}

export function isIterativeProjectTurn(messages: readonly Turn[], options: { hasProject?: boolean } = {}): boolean {
  if (!options.hasProject && !conversationHasProject(messages)) return false;
  const request = latestUserRequest(messages);
  if (!request) return false;
  if (FRESH_START_RE.test(request) && !ADD_TO_EXISTING_RE.test(request)) return false;
  // Only a request that changes the project; a question about it keeps its normal (chat) routing.
  return classifyBuildIntent([{ role: "user", content: request }], { hasProject: true }).intent === "build";
}

/** A game keeps its game preview on follow-ups; everything else is a website. */
export function inferProjectCategory(messages: readonly Turn[], pinned?: string): "website" | "game" {
  if (pinned === "game") return "game";
  if (pinned === "website") return "website";
  for (const turn of messages) {
    if (turn.role === "system") continue;
    const text = textOf(turn.content);
    if (/<canvas[\s>]/i.test(text) && /requestAnimationFrame|keydown|keyup/.test(text)) return "game";
  }
  return "website";
}
