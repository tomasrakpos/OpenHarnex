/**
 * Phase 5: Iterative Code Editing & Project Artifact Versioning (`iterativePayload.ts`).
 *
 * Prevents full-project amnesia when the user asks for incremental changes
 * (e.g., "Make that button blue" or "Add a pricing section") by:
 * 1. Resolving the latest active `project_artifacts` / `db.versions` / code snapshot.
 * 2. Injecting `[CURRENT CODE STATE]` into the system prompt alongside up to
 *    the 15 most recent conversation turns.
 * 3. Auto-persisting a new versioned artifact (`version = previous + 1`,
 *    `is_current = true`) after every assistant reply that outputs code.
 */

import { db } from "@/db";
import { classifyBuildIntent } from "@/lib/buildIntent";
import { MAX_HISTORY_MESSAGES, SNAPSHOT_HEADER, buildProjectSnapshotText } from "@/lib/context";
import { extractProjectFiles, mergeProjectFileVersions } from "@/lib/codefiles";
import {
  CORE_SYSTEM_BLOCK,
  PLAIN_CHAT_SYSTEM_BLOCK,
  hasCoreSystemPrompt,
  hasPlainChatPrompt,
} from "@/lib/coreSystemPrompt";
import {
  artifactToProjectVersion,
  getLatestCloudArtifact,
  saveCloudArtifact,
} from "@/lib/cloudDb";
import { uuidId } from "@/lib/id";
import type { ChatMessageInput, Message, ProjectVersion, VirtualFile } from "@/lib/types";

/**
 * The most messages ever sent. This used to be 15, applied silently: after about seven exchanges the start of the
 * conversation simply stopped existing for the model. History is now limited by size (see `compactForApi` in the
 * chats store), which keeps everything that fits and folds the rest into a summary.
 */
export const MAX_RECENT_HISTORY_MESSAGES = MAX_HISTORY_MESSAGES;

/** A project dump in the system prompt (only used when the thread itself has none) stays under the server's cap. */
const SYSTEM_CODE_STATE_MAX = 22_000;

/**
 * Build-intent continuity directive for the browser BYOK path (anti-greeting +
 * iterative editing + complete code). NO Harnex identity here: rule 4.4 decides
 * identity SERVER-SIDE only for a router with agent_mode = true, and the client
 * must never claim it. Plain chat does not get this directive at all (B7) — it
 * gets PLAIN_CHAT_SYSTEM_BLOCK so a greeting stays a greeting.
 */
export const ITERATIVE_SYSTEM_DIRECTIVE = `قوانین حیاتی و غیرقابل‌تغییر (ویرایش تدریجی پروژه):
۱. اکیداً ممنوع است در ابتدای پیام‌ها از عباراتی مثل «سلام»، «سلام داداش»، «سلام دوست من»، «درود» یا هرگونه احوال‌پرسی تکراری استفاده کنی. مستقیماً، حرفه‌ای و دقیق وارد پاسخ فنی و اجرای دستور شو.
۲. این پروژه در حال توسعه تدریجی است؛ در صورتی که تگ [CURRENT CODE STATE] وجود دارد، کدهای موجود را حفظ کرده و تنها تغییرات درخواستی را روی فایل‌ها اعمال کن و هرگز کل پروژه را از صفر بازنویسی نکن.
۳. همیشه کد کامل، تمیز و قابل اجرا (بدون خلاصه‌سازی با // ... rest of code) برگردان تا پیش‌نمایش زنده بلافاصله رندر شود.`;

export interface ResolvedCodeState {
  version: number;
  filePath: string;
  codeContent: string;
  files: VirtualFile[];
  previewType: "react" | "html" | "game";
}

function inferPreviewType(files: VirtualFile[]): "react" | "html" | "game" {
  const first = files[0];
  if (!first) return "react";
  if (first.language === "html" || first.path.endsWith(".html")) {
    return /<canvas[\s>]|requestAnimationFrame/i.test(first.content) ? "game" : "html";
  }
  return "react";
}

/**
 * Resolves the latest active code state for a conversation:
 * 1. Cloud `project_artifacts` (`is_current = true`) when online & authenticated
 * 2. Local `db.versions` cache (`isCurrent` / highest version / newest timestamp)
 * 3. Fallback scan of the most recent assistant message containing code blocks
 */
export async function resolveLatestCodeState(
  conversationId: string,
  threadMessages?: readonly Message[],
): Promise<ResolvedCodeState | null> {
  if (!conversationId) return null;

  // 1. The thread being answered is the truth about the current project. Every assistant turn's files are applied on
  //    top of the previous state (newest wins per path, a cut-off file never replaces a complete one), so a partial
  //    edit still yields the full project. A stored "latest version" can belong to another branch or hold only the
  //    files of the last partial edit; it is only a fallback, and asking the cloud for it costs a round trip on
  //    every message.
  if (threadMessages && threadMessages.length > 0) {
    let merged: VirtualFile[] = [];
    let version = 0;
    for (const msg of threadMessages) {
      if (msg.role !== "assistant" || !msg.content.trim()) continue;
      const extracted = extractProjectFiles(msg.content);
      if (extracted.length === 0) continue;
      merged = mergeProjectFileVersions(merged, extracted);
      version += 1;
    }
    if (merged.length > 0) {
      const primary = merged[0]!;
      return {
        version,
        filePath: primary.path,
        codeContent: primary.content,
        files: merged,
        previewType: inferPreviewType(merged),
      };
    }
  }

  // 2. Cloud `project_artifacts` (`is_current = true`) when online & authenticated
  const cloudLatest = await getLatestCloudArtifact(conversationId);
  if (cloudLatest && cloudLatest.codeContent.trim()) {
    return {
      version: cloudLatest.version,
      filePath: cloudLatest.filePath,
      codeContent: cloudLatest.codeContent,
      files: cloudLatest.files,
      previewType: cloudLatest.previewType,
    };
  }

  // 3. Local Dexie `db.versions` cache
  try {
    const localVersions = await db.versions.where("chatId").equals(conversationId).toArray();
    if (localVersions.length > 0) {
      const sorted = [...localVersions].sort((a, b) => {
        if (a.isCurrent && !b.isCurrent) return -1;
        if (!a.isCurrent && b.isCurrent) return 1;
        if ((b.version ?? 0) !== (a.version ?? 0)) return (b.version ?? 0) - (a.version ?? 0);
        return b.createdAt - a.createdAt;
      });
      const top = sorted[0]!;
      const primary = top.files[0];
      const code = top.codeContent ?? primary?.content ?? "";
      if (code.trim()) {
        return {
          version: top.version ?? localVersions.length,
          filePath: top.filePath ?? primary?.path ?? "App.tsx",
          codeContent: code,
          files: top.files,
          previewType: top.previewType ?? inferPreviewType(top.files),
        };
      }
    }
  } catch {
    // Ignore Dexie read errors in non-browser unit tests.
  }

  return null;
}

/**
 * Formats the `[CURRENT CODE STATE]` system block from a `ResolvedCodeState`.
 */
export function formatCurrentCodeStateBlock(state: ResolvedCodeState | null): string {
  if (!state || !state.codeContent.trim()) return "";

  if (state.files.length <= 1) {
    return `\n\n[CURRENT CODE STATE]\nFile: ${state.filePath} (Version ${state.version})\n\`\`\`\n${state.codeContent}\n\`\`\``;
  }

  const serializedFiles = state.files
    .slice(0, 8)
    .map((f) => `File: ${f.path} (Version ${state.version})\n\`\`\`${f.language || ""}\n${f.content}\n\`\`\``)
    .join("\n\n");

  return `\n\n[CURRENT CODE STATE]\n${serializedFiles}`;
}

/**
 * Phase 5.1: Standalone `buildChatPayload` builder for iterative editing + 15-turn memory.
 */
export async function buildChatPayload(
  conversationId: string,
  newUserPrompt: string,
  existingMessages?: readonly Message[],
  customSystemPrompt?: string,
): Promise<ChatMessageInput[]> {
  const sourceMessages =
    existingMessages ??
    (conversationId
      ? await db.messages
          .where("chatId")
          .equals(conversationId)
          .sortBy("createdAt")
          .catch(() => [])
      : []);

  const latestCodeState = await resolveLatestCodeState(conversationId, sourceMessages);

  // B7: chat is the default; only an explicit build/edit gets the builder core
  // prompt + continuity directive. Plain chat gets the short chat prompt only.
  const intent = classifyBuildIntent([{ role: "user", content: newUserPrompt }], {
    hasProject: Boolean(latestCodeState),
  }).intent;
  const systemParts: string[] = [intent === "build" ? CORE_SYSTEM_BLOCK : PLAIN_CHAT_SYSTEM_BLOCK];
  if (customSystemPrompt?.trim()) {
    systemParts.push(customSystemPrompt.trim());
  }
  if (intent === "build") {
    systemParts.push(ITERATIVE_SYSTEM_DIRECTIVE);
  }

  const codeBlock = formatCurrentCodeStateBlock(latestCodeState);
  if (codeBlock) {
    systemParts.push(codeBlock.trim());
  }

  const recentTurns: ChatMessageInput[] = sourceMessages
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim().length > 0)
    .slice(-MAX_RECENT_HISTORY_MESSAGES)
    .map((m) => ({
      role: m.role,
      content: m.content,
    }));

  // Avoid duplicating `newUserPrompt` if caller already persisted it at the tail of `existingMessages`
  const tail = recentTurns[recentTurns.length - 1];
  const needsPromptAppend =
    Boolean(newUserPrompt.trim()) &&
    !(tail && tail.role === "user" && tail.content.trim() === newUserPrompt.trim());

  return [
    { role: "system", content: systemParts.join("\n\n") },
    ...recentTurns,
    ...(needsPromptAppend ? [{ role: "user" as const, content: newUserPrompt }] : []),
  ];
}

/**
 * Enriches an already-assembled `ChatMessageInput[]` array with `[CURRENT CODE STATE]`,
 * the anti-greeting + iterative editing directive, and caps non-system history to 15 turns.
 */
export function enrichChatInputsWithCodeState(
  inputs: readonly ChatMessageInput[],
  codeState: ResolvedCodeState | null,
): ChatMessageInput[] {
  const systemMsgs = inputs.filter((m) => m.role === "system");
  // Every turn is kept: the size budget (compactForApi) already decided what fits.
  const convoMsgs = inputs.filter((m) => m.role !== "system").slice(-MAX_HISTORY_MESSAGES);

  const existingSysText = systemMsgs.map((s) => s.content).join("\n\n").trim();
  const hasDirective = existingSysText.includes("اکیداً ممنوع است در ابتدای پیام‌ها");
  const hasCodeTag = existingSysText.includes("[CURRENT CODE STATE]");
  // The project is already pinned in the conversation (the snapshot in the user's last message): it is not sent a
  // second time here, where it could disagree with the first copy and push the system message past the server cap.
  const projectAlreadyPinned = convoMsgs.some((m) => m.role === "user" && m.content.includes(SNAPSHOT_HEADER));
  // B7: chat is the default; an active project or an explicit build/edit is build.
  const intent = classifyBuildIntent(inputs, { hasProject: Boolean(codeState) }).intent;

  const nextSysParts: string[] = [];
  // The base prompt depends on intent (BYOK goes straight to the provider, so
  // the server-side injection never runs for it). Chat gets the short chat
  // prompt; build gets the lean builder core + continuity directive.
  if (intent === "build") {
    if (!hasCoreSystemPrompt(existingSysText)) nextSysParts.push(CORE_SYSTEM_BLOCK);
  } else if (!hasPlainChatPrompt(existingSysText)) {
    nextSysParts.push(PLAIN_CHAT_SYSTEM_BLOCK);
  }
  if (existingSysText) nextSysParts.push(existingSysText);
  if (intent === "build" && !hasDirective) nextSysParts.push(ITERATIVE_SYSTEM_DIRECTIVE);
  if (!hasCodeTag && !projectAlreadyPinned && codeState) {
    let block = formatCurrentCodeStateBlock(codeState).trim();
    if (block.length > SYSTEM_CODE_STATE_MAX) {
      // Too big for one message: list every file, show what fits (never silently drop files).
      block = `[CURRENT CODE STATE]\n${buildProjectSnapshotText(codeState.files, { budget: SYSTEM_CODE_STATE_MAX - 2_000 }) ?? ""}`.trim();
    }
    if (block) nextSysParts.push(block);
  }

  return [
    { role: "system", content: nextSysParts.join("\n\n") },
    ...convoMsgs,
  ];
}

/**
 * Phase 5.2: Automatically saves a new versioned `project_artifacts` record
 * (`version = previous + 1`, `is_current = true`) whenever an assistant turn
 * produces runnable/previewable code files.
 */
export async function persistGeneratedArtifactVersion(
  conversationId: string,
  messageId: string,
  assistantContent: string,
  /** The whole project after this reply. Defaults to the files in this reply alone (older callers). */
  projectFiles?: readonly VirtualFile[],
): Promise<ProjectVersion | null> {
  if (!conversationId || !assistantContent.trim()) return null;
  const files = projectFiles && projectFiles.length > 0 ? [...projectFiles] : extractProjectFiles(assistantContent);
  if (files.length === 0) return null;

  const primary =
    files.find((f) => /^(src\/)?App\.(tsx|jsx)$/i.test(f.path)) ??
    files.find((f) => f.path === "index.html") ??
    files[0]!;
  const previewType = inferPreviewType(files);

  // 1. Save to Cloud PostgreSQL `project_artifacts` (`version = max + 1`, `is_current = true`)
  const cloudSaved = await saveCloudArtifact(conversationId, {
    messageId,
    filePath: primary.path,
    codeContent: primary.content,
    files,
    previewType,
  });

  if (cloudSaved) {
    const versionRow = artifactToProjectVersion(cloudSaved);
    await db.versions
      .where("chatId")
      .equals(conversationId)
      .modify({ isCurrent: false })
      .catch(() => undefined);
    await db.versions.put(versionRow).catch(() => undefined);
    return versionRow;
  }

  // 2. Local Dexie cache fallback (guest / offline dev)
  try {
    const existing = await db.versions.where("chatId").equals(conversationId).toArray();
    const maxVer = existing.reduce((max, row) => Math.max(max, row.version ?? 0), existing.length);
    const nextVersion = maxVer + 1;

    await db.versions
      .where("chatId")
      .equals(conversationId)
      .modify({ isCurrent: false })
      .catch(() => undefined);

    const localRow: ProjectVersion = {
      id: uuidId(),
      chatId: conversationId,
      messageId,
      label: `v${nextVersion} · ${primary.path}`,
      files,
      version: nextVersion,
      filePath: primary.path,
      codeContent: primary.content,
      previewType,
      isCurrent: true,
      createdAt: Date.now(),
    };
    await db.versions.put(localRow);
    return localRow;
  } catch {
    return null;
  }
}
