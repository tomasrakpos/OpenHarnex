// App state chats; change state/actions here and keep local persistence in sync.
import { create } from "zustand";
import {
  db,
  deleteChatCascade,
  getMessages,
  listChats,
} from "@/db";
import { getProviderKey } from "@/db/vault";
import { buildThread, deepestLeaf, lastLeaf, resumeLeaf } from "@/lib/branching";
import { streamChat } from "@/lib/chatClient";
import { ResumeCoordinator, isResumableFailure } from "@/lib/autoResume";
import { classifyBuildIntent } from "@/lib/buildIntent";
import {
  MAX_HISTORY_MESSAGES,
  MESSAGE_SOFT_LIMIT,
  SNAPSHOT_HEADER,
  buildProjectHistory,
  buildProjectSnapshotText,
  contextBudget,
  pathsTouchedByLastAnswer,
  slimAssistantCodeBlocks,
  splitForMessageCap,
} from "@/lib/context";
import { extractProjectFiles, looksLikeWebProject, mergeProjectFileVersions } from "@/lib/codefiles";
import {
  MAX_AUTO_CONTINUES,
  MIN_CONTINUATION_GROWTH,
  buildContinuationThread,
  recordedFinishReason,
  replyIsCutOff,
} from "@/lib/cutOff";
import { flagInterruptedMessages } from "@/lib/interrupted";
import { endsInsideCodeFence } from "@/lib/codeCompleteness";
import { buildOutputBudget } from "@/lib/outputLimit";
import { startStreamKeepAlive } from "@/lib/streamKeepAlive";
import { syncBeforeUnloadGuard } from "@/lib/streamGuard";
import { createStreamSafetySanitizer, sanitizeScratchpadLeakage } from "@/lib/streamSanitizer";
import { checkBackendPreviewIntent, streamServerChat, type ServerBilling } from "@/lib/serverChat";
import { inferSkillFromMessages } from "@/lib/skillHeuristic";
import {
  MAX_KEY_ATTEMPTS,
  canRotateKey,
  getProviderKeyCandidates,
  markKeyFailure,
  markKeySuccess,
} from "@/lib/keyPool";
import {
  MAX_ROUTE_ATTEMPTS,
  buildModelRoutes,
  canRotateRoute,
  markRouteFailure,
  markRouteSuccess,
  orderRoutes,
} from "@/lib/modelRoutes";
import { estimateMessages, estimateTokens, deriveTitle } from "@/lib/tokens";
import { blobToBase64, processFile } from "@/lib/media";
import { uid, uuidId } from "@/lib/id";
import {
  artifactToProjectVersion,
  cloudDtoToArtifact,
  cloudDtoToChat,
  cloudDtoToMessage,
  deleteCloudConversation,
  fetchCloudConversationDetail,
  patchCloudConversation,
  sendCloudInterruptBeacon,
  upsertCloudConversation,
  upsertCloudMessage,
} from "@/lib/cloudDb";
import {
  enrichChatInputsWithCodeState,
  persistGeneratedArtifactVersion,
  resolveLatestCodeState,
} from "@/lib/iterativePayload";
import { onUserSubmitStatus, resolveStatusMode } from "@/lib/statusManager";
import { currentAccessToken } from "@/lib/supabase";
import {
  navigateToConversation,
  navigateToLobby,
  parseChatIdFromPath,
} from "@/lib/urlRouter";
import {
  executeWithRouterFailover,
  ROUTER_MAX_FAILOVER_ATTEMPTS,
  RouterScheduler,
} from "@/lib/routerEngine";
import { useAuthStore } from "@/stores/auth";
import { useUiStore } from "@/stores/ui";
import {
  buildCombinedRouters,
  eligibleFreeModelsForLocalProvider,
  isAdminPublicRouter,
  isRouterSelectionId,
  parseRouterSelectionId,
  useRoutersStore,
  type CombinedRouterItem,
} from "@/stores/routers";
import type {
  AIModel,
  Attachment,
  Chat,
  ChatMessageInput,
  ChatParams,
  ElementEditContext,
  ElementEditFileSnapshot,
  ErrorKind,
  Message,
  Provider,
  SkillId,
  VirtualFile,
} from "@/lib/types";
import { useSettingsStore } from "@/stores/settings";
import { useProvidersStore } from "@/stores/providers";
import {
  DEMO_PROVIDER_ID,
  DEMO_WEB_DESIGN_MODEL_ID,
  demoModel,
  demoProvider,
  demoWebDesignModel,
  SERVER_PROVIDER_ID,
  serverProvider,
  useCatalogStore,
} from "@/stores/catalog";

/**
 * Site (admin-panel, publicly shared) providers are the ONLY selections that
 * spend signup credits. User-added providers, user routers and plain BYOK
 * routes are credit-free — a zero credit balance must never block them.
 * (The server re-checks site billing authoritatively for /api/chat.)
 */
export function isCreditSiteProvider(providerId: string): boolean {
  return (
    providerId === SERVER_PROVIDER_ID ||
    (import.meta.env.DEV && providerId === DEMO_PROVIDER_ID)
  );
}

export interface StreamingState {
  chatId: string;
  messageId: string;
  content: string;
  reasoning: string;
  startedAt: number;
  /**
   * True ONLY when the active stream is billed against site signup credits
   * (admin-panel catalog models, dev demo site models, or admin public routers).
   * User-added BYOK providers and user BYOK routers set this to `false` so the
   * credit gauge never drains optimistically during BYOK streaming.
   */
  consumesCredits?: boolean;
  skillId?: SkillId;
  skillSourcesCount?: number;
  /** Latest `<status>` the model announced this turn (never part of `content`). */
  liveStatus?: string | null;
}

interface ChatsState {
  chats: Chat[];
  activeChatId: string | null;
  messages: Message[];
  attachments: Attachment[];
  streaming: StreamingState | null;
  /** Phase 7: Resettable per-prompt dynamic status message (never carries over stale text). */
  statusMessage: string;
  loading: boolean;
  error: { kind: ErrorKind; message: string } | null;
  setStatusMessage: (status: string) => void;
  reset: () => void;
  load: () => Promise<void>;
  /**
   * Silent re-read after a background sync pull. Unlike `load()` it never
   * prunes draft chats, never switches the active chat unless it disappeared,
   * and is safe to call on window focus.
   */
  refresh: () => Promise<void>;
  startNewChat: () => void;
  createChat: (options?: Partial<Pick<Chat, "providerId" | "modelId" | "systemPrompt">>) => Promise<Chat>;
  selectChat: (id: string) => Promise<void>;
  deleteChat: (id: string) => Promise<void>;
  renameChat: (id: string, title: string) => Promise<void>;
  togglePin: (id: string) => Promise<void>;
  setSystemPrompt: (prompt: string) => Promise<void>;
  setChatModel: (providerId: string, modelId: string) => Promise<void>;
  setParams: (patch: Partial<ChatParams>) => Promise<void>;
  setChatPreviewEnabled: (chatId: string, enabled: boolean) => Promise<void>;
  send: (text: string, options?: { editContext?: ElementEditContext }) => Promise<void>;
  stop: () => void;
  regenerate: (messageId: string) => Promise<void>;
  editAndResend: (messageId: string, text: string) => Promise<void>;
  switchBranch: (messageId: string, direction: 1 | -1) => Promise<void>;
  deleteMessage: (messageId: string) => Promise<void>;
  addFiles: (files: File[]) => Promise<{ added: number; errors: string[] }>;
  removeAttachment: (id: string) => Promise<void>;
  clearError: () => void;
  streamInto: (
    chat: Chat,
    provider: Provider,
    model: AIModel,
    thread: Message[],
    assistantId: string,
    seed?: { content?: string; reasoning?: string },
  ) => Promise<void>;
  /**
   * One streaming attempt, exactly as it always worked. `streamInto` wraps it: after the attempt it finishes the
   * reply by itself when the model was cut off (see `finishCutOffReply`).
   */
  streamOnce: (
    chat: Chat,
    provider: Provider,
    model: AIModel,
    thread: Message[],
    assistantId: string,
    seed?: { content?: string; reasoning?: string },
  ) => Promise<void>;
  /** Carries a reply on from where it stopped. `auto` is set when the app (not the user) asked for it. */
  continueMessage: (messageId: string, options?: { auto?: boolean }) => Promise<void>;
  /** While a reply was cut off (token limit / dropped connection), keeps asking the model to carry on. */
  finishCutOffReply: (messageId: string) => Promise<void>;
}

let activeAbort: AbortController | null = null;
let activeStreamAccessToken: string | null = null;

// Progressive persistence: flush the in-flight assistant message to IndexedDB
// every ~1s (and once more on pagehide) so a refresh or an accidental
// navigation never loses generated text. The success/error paths overwrite
// the same row at stream end.
const PARTIAL_FLUSH_MS = 1000;
let partialFlushTimer: ReturnType<typeof setTimeout> | null = null;
let partialFlushGen = 0;

/** Called at stream end: pending/in-flight partial writes must not overwrite the final row. */
function cancelPendingPartialFlush(): void {
  partialFlushGen += 1;
  if (partialFlushTimer !== null) {
    clearTimeout(partialFlushTimer);
    partialFlushTimer = null;
  }
}

async function flushPartialToDexie(
  getState: () => ChatsState,
  assistantId: string,
): Promise<void> {
  const genAtStart = partialFlushGen;
  const streaming = getState().streaming;
  if (!streaming || streaming.messageId !== assistantId) return;
  const persisted = getState().messages.find((m) => m.id === assistantId);
  if (!persisted) return;
  if (genAtStart !== partialFlushGen) return;
  try {
    await db.messages.put({
      ...persisted,
      content: streaming.content,
      reasoning: streaming.reasoning.trim() ? streaming.reasoning : undefined,
    });
  } catch {
    // Best effort: a mid-stream storage error must never kill the stream.
  }
}

function schedulePartialFlush(getState: () => ChatsState, assistantId: string): void {
  if (partialFlushTimer !== null) return;
  partialFlushTimer = setTimeout(() => {
    partialFlushTimer = null;
    void flushPartialToDexie(getState, assistantId);
  }, PARTIAL_FLUSH_MS);
}

function defaultChatParams(): ChatParams {
  const settings = useSettingsStore.getState().settings;
  return { temperature: settings.temperature, topP: settings.topP, maxTokens: settings.maxTokens };
}

const clientRouterScheduler = new RouterScheduler();

function routerVirtualProvider(router: CombinedRouterItem): Provider {
  const now = Date.now();
  const isAdminNative = isAdminPublicRouter(router);
  return {
    id: "router",
    name: isAdminNative ? "OpenHarnex" : (router.providerName || "OpenHarnex"),
    baseUrl: "",
    apiFormat: "openai",
    auth: { header: "", prefix: "" },
    extraHeaders: {},
    timeoutMs: 30_000,
    useProxy: false,
    enabled: true,
    favorite: false,
    order: 0,
    managed: isAdminNative || router.source === "server",
    paths: {},
    hasKey: true,
    createdAt: now,
    updatedAt: now,
  };
}

function routerVirtualModel(router: CombinedRouterItem): AIModel {
  const now = Date.now();
  return {
    id: router.selectionId,
    providerId: "router",
    modelId: router.selectionId,
    displayName: router.name,
    capabilities: (router.capabilities.length > 0 ? router.capabilities : ["text"]) as AIModel["capabilities"],
    tier: "free",
    pricingTier: "free",
    enabled: true,
    favorite: false,
    order: 0,
    source: "preset",
    createdAt: now,
    updatedAt: now,
  };
}

export function resolveTarget(chat: Chat): { provider: Provider; model: AIModel } | { error: string } {
  const localProviders = useProvidersStore.getState().providers;
  const localModels = useProvidersStore.getState().models;
  const serverModels = useCatalogStore.getState().providerModels;
  const providers = serverModels.length > 0 ? [...localProviders, serverProvider()] : [...localProviders];
  const models = serverModels.length > 0 ? [...localModels, ...serverModels] : [...localModels];
  if (import.meta.env.DEV) {
    providers.push(demoProvider());
    models.push(demoModel(), demoWebDesignModel());
  }

  if (isRouterSelectionId(chat.modelId)) {
    const routersState = useRoutersStore.getState();
    const combined = buildCombinedRouters(
      routersState.publicRouters,
      routersState.localRouters,
      providers,
      models,
    );
    const router = combined.find((r) => r.selectionId === chat.modelId);
    if (router) {
      if (router.activeMemberCount === 0) return { error: "router.disabledEmpty" };
      return {
        provider: routerVirtualProvider(router),
        model: routerVirtualModel(router),
      };
    }
  }
  const provider = providers.find((p) => p.id === chat.providerId && p.enabled);
  const model = models.find((m) => m.id === chat.modelId && m.enabled && !m.locked);
  if (provider && model && model.providerId === provider.id) return { provider, model };
  for (const candidate of providers.filter((p) => p.enabled).sort((a, b) => Number(b.favorite) - Number(a.favorite))) {
    const candidateModels = models
      .filter((m) => m.providerId === candidate.id && m.enabled && !m.locked)
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.order - b.order);
    const first = candidateModels[0];
    if (first) return { provider: candidate, model: first };
  }
  // If all individual provider models are hidden/disabled, fall back to an active
  // router (preferring public admin native OpenHarnex routers) so chat stays usable.
  const routersState = useRoutersStore.getState();
  const fallbackCombined = buildCombinedRouters(
    routersState.publicRouters,
    routersState.localRouters,
    providers,
    models,
  );
  const fallbackRouter =
    fallbackCombined.find((r) => isAdminPublicRouter(r) && r.activeMemberCount > 0) ??
    fallbackCombined.find((r) => r.activeMemberCount > 0);
  if (fallbackRouter) {
    return {
      provider: routerVirtualProvider(fallbackRouter),
      model: routerVirtualModel(fallbackRouter),
    };
  }
  if (providers.length === 0) return { error: "error.noProvider" };
  if (models.length === 0) return { error: "error.noModel" };
  return { error: "error.noModel" };
}

export function activeThread(messages: Message[], chat: Chat | null | undefined): Message[] {
  if (!chat) return [];
  // `chat.currentLeafId` can be written by several independent actors: the send
  // path, branch switching, cloud hydration, and the account-sync engine (which
  // replaces the whole chat row on every pull — every 60s, and on each focus or
  // visibility change). Any of them can persist a stale leaf that points at the
  // user's question instead of the reply, and then the finished answer is simply
  // not in the rendered thread. Deriving the leaf from the message tree means no
  // stale writer can ever hide a reply again; an intentional branch switch still
  // works because it parks the leaf on a real terminal node.
  return buildThread(messages, resumeLeaf(messages, chat.currentLeafId));
}

/**
 * Returns true only when the active conversation is actually building or
 * editing a previewable project (classified by the backend preview-intent
 * algorithm or containing runnable HTML/CSS/JS/JSX code). Always false in the
 * lobby (no messages) and in ordinary chat/search/Q&A conversations.
 */
export function isChatPreviewAvailable(
  chat: Chat | null | undefined,
  messages: Message[],
): boolean {
  if (!chat) return false;
  const thread = activeThread(messages, chat);
  if (thread.length === 0) return false;
  if (chat.previewEnabled) return true;
  for (let i = thread.length - 1; i >= 0; i -= 1) {
    const msg = thread[i];
    if (msg?.role === "assistant" && msg.content && looksLikeWebProject(msg.content)) {
      return true;
    }
  }
  return false;
}

export const ELEMENT_EDIT_MARKER = "[OPENBENI_ELEMENT_EDIT]";

const MAX_EMBEDDED_PROJECT_CHARS = 52_000;

const CLIENT_ELEMENT_EDIT_SYSTEM_PROMPT = [
  "Active task: SURGICAL IN-PLACE ELEMENT EDIT on an existing web/app project.",
  "CRITICAL RULES — FOLLOW STRICTLY:",
  "1. DO NOT rebuild, redesign, or replace the existing page with a different design.",
  "2. Preserve the ENTIRE existing project — background, colors, theme, layout, typography, copy, styles, scripts, and every unrelated element — verbatim.",
  "3. Modify ONLY the selected target element to satisfy the user's request.",
  "4. Output the complete updated project file(s) in standard fenced code blocks preserving exact filenames so the preview updates in place with ONLY that change.",
].join("\n");

function findLatestProjectFilesInThread(
  thread: Message[],
  beforeIndex: number,
): ElementEditFileSnapshot[] {
  // Current project = every earlier assistant turn's files applied in order.
  let merged: VirtualFile[] = [];
  for (let i = 0; i < beforeIndex; i += 1) {
    const msg = thread[i];
    if (!msg || msg.role !== "assistant" || !msg.content.trim()) continue;
    const files = extractProjectFiles(msg.content);
    if (files.length > 0) merged = mergeProjectFileVersions(merged, files);
  }
  return merged.map((f) => ({ path: f.path, language: f.language, content: f.content }));
}

/** Does this turn write or change a project (so the answer may be a whole page long)? */
function isBuildTurn(thread: Message[]): boolean {
  const mode = useUiStore.getState().skillMode;
  if (mode === "website" || mode === "game") return true;
  const hasProject = findLatestProjectFilesInThread(thread, thread.length).length > 0;
  const turns = thread.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content }));
  return classifyBuildIntent(turns, { hasProject }).intent === "build";
}

export function formatElementEditApiContent(
  message: Message,
  isLatestEdit: boolean,
  fallbackFiles: ElementEditFileSnapshot[],
): string {
  const ctx = message.editContext;
  if (!ctx) return message.content;

  if (!isLatestEdit) {
    return `[Edited preview element ${ctx.label} (${ctx.selector})]: ${message.content}`;
  }

  const projectFiles =
    ctx.projectFiles && ctx.projectFiles.length > 0 ? ctx.projectFiles : fallbackFiles;

  const lines: string[] = [
    ELEMENT_EDIT_MARKER,
    "SURGICAL IN-PLACE ELEMENT EDIT — DO NOT REBUILD OR REDESIGN THE PAGE.",
    "Preserve the existing project files below 100% intact (keep the exact same theme, colors, layout, sections, text, styles, and scripts). Modify ONLY the selected target element below to fulfill the user's request, and output the complete updated file(s) in fenced code blocks using the exact same filenames.",
    "",
    "Selected target element:",
    `- Label: \`${ctx.label}\``,
    `- CSS Selector: \`${ctx.selector}\``,
  ];
  if (ctx.text) {
    lines.push(`- Current text: "${ctx.text.slice(0, 160)}"`);
  }
  if (ctx.outerHtml) {
    lines.push(`- Current outerHTML:\n\`\`\`html\n${ctx.outerHtml.slice(0, 2400)}\n\`\`\``);
  }

  if (projectFiles.length > 0) {
    let used = lines.join("\n").length;
    const embedded: string[] = [];
    for (const file of projectFiles) {
      const lang = file.language || "html";
      const block = `\`\`\`${lang} ${file.path}\n${file.content}\n\`\`\``;
      if (used + block.length + 200 <= MAX_EMBEDDED_PROJECT_CHARS) {
        embedded.push(block);
        used += block.length + 2;
      }
    }
    if (embedded.length > 0) {
      lines.push(
        "",
        "Current project files (edit THESE exact files in place — do NOT start over):",
        ...embedded,
      );
    } else {
      lines.push(
        "",
        "Current project files are in the previous assistant message in this conversation — edit THOSE exact files in place and do NOT start over.",
      );
    }
  }

  lines.push("", `User's requested change on the selected element:\n${message.content}`);
  return lines.join("\n");
}

function buildIntentMessages(
  thread: Message[],
  attachmentMap: Map<string, Attachment>,
): Array<{ role: Message["role"]; content: string; hasImages: boolean }> {
  let lastEditIdx = -1;
  for (let i = thread.length - 1; i >= 0; i -= 1) {
    if (thread[i]?.role === "user" && thread[i]?.editContext) {
      lastEditIdx = i;
      break;
    }
  }
  return thread.map((m, idx) => ({
    role: m.role,
    content:
      idx === lastEditIdx && m.editContext
        ? `${ELEMENT_EDIT_MARKER} (${m.editContext.label}) ${m.content}`
        : m.content,
    hasImages: m.attachments.some((id) => attachmentMap.get(id)?.kind === "image"),
  }));
}

/** The snapshot is merged into the user's last message while the result stays under this (the server refuses 32,000). */
const MERGED_MESSAGE_LIMIT = 30_000;
const SNAPSHOT_JOIN = "\n\n---\n\n";

/**
 * Time-travel: every successful generation or edit that produces code leaves
 * an automatic snapshot in the chat's version history (kept by the preview
 * panel for Undo/Redo restore). Versioning is best-effort and must never
 * break the main flow.
 */
async function autoVersionIfCode(
  chatId: string,
  messageId: string,
  content: string,
  thread: Message[] = [],
): Promise<void> {
  try {
    // A version is the WHOLE project after this reply (earlier files with this reply's changes applied), not only the
    // files the reply happened to contain: otherwise "the current version" is whatever the last partial edit held.
    const earlier = findLatestProjectFilesInThread(thread, thread.length) as VirtualFile[];
    const project = mergeProjectFileVersions(earlier, extractProjectFiles(content));
    await persistGeneratedArtifactVersion(chatId, messageId, content, project.length > 0 ? project : undefined);
    // Prune: keep the newest 50 snapshots per chat in local Dexie cache.
    const rows = await db.versions.where("chatId").equals(chatId).toArray();
    if (rows.length > 50) {
      const sorted = rows.sort((a, b) => a.createdAt - b.createdAt);
      await db.versions.bulkDelete(sorted.slice(0, rows.length - 50).map((row) => row.id));
    }
  } catch {
    // Snapshotting is auxiliary; swallow failures by design.
  }
}

/**
 * Sliding-window compaction keeps the last turns verbatim. Everything older
 * is replaced by one structured, local summary so the model never loses the
 * thread of the conversation (and never needs another LLM call to compact).
 */
function summarizeDroppedTurns(dropped: ChatMessageInput[]): string {
  const lines: string[] = [];
  for (const m of dropped) {
    const text = m.content.replace(/\s+/g, " ").trim();
    if (!text) continue;
    const cap = m.role === "user" ? 160 : 120;
    const snippet = text.length > cap ? `${text.slice(0, cap)}…` : text;
    lines.push(`- ${m.role === "user" ? "User" : "Assistant"}: ${snippet}`);
  }
  const picked = lines.slice(0, 24);
  if (lines.length > picked.length) picked.push(`- …and ${lines.length - picked.length} more earlier turns`);
  return [
    `[Earlier conversation summary — ${dropped.length} turns omitted to fit the context window]`,
    ...picked,
  ].join("\n");
}
/**
 * Keeps project-build threads grounded and sendable.
 *
 * The CURRENT project (rebuilt from the thread being answered, never from a stored "latest version" that may belong
 * to another branch or hold only the last partial edit) is attached once, right before the user's message, with a
 * short project history. Old answers carry a placeholder instead of their code, so nothing is sent twice. The
 * conversation keeps all of its turns while they fit the model's budget; when they do not, the oldest turns are
 * folded into a local summary (never silently dropped). Everything stays under the server's per-message cap.
 */
function compactForApi(
  out: ChatMessageInput[],
  thread: Message[],
  model?: Pick<AIModel, "contextWindow">,
): ChatMessageInput[] {
  const budget = contextBudget(model?.contextWindow);
  const totalOf = (msgs: ChatMessageInput[]): number => msgs.reduce((n, m) => n + m.content.length, 0);
  const needsSingle = out.some((m) => m.role === "assistant" && m.content.length > MESSAGE_SOFT_LIMIT);
  const needsTotal = totalOf(out) > budget.total;
  const tooMany = out.length > MAX_HISTORY_MESSAGES;

  const files = findLatestProjectFilesInThread(thread, thread.length);
  const lastMsg = out[out.length - 1];
  const trailingAlreadyEmbeds =
    !!lastMsg &&
    lastMsg.role === "user" &&
    (lastMsg.content.includes(SNAPSHOT_HEADER) ||
      lastMsg.content.includes("Current project files (edit THESE exact files"));
  const attachProject = files.length > 0 && !trailingAlreadyEmbeds;

  if (!needsSingle && !needsTotal && !tooMany && !attachProject) return out;

  // Old code lives in the snapshot, not in old answers; user text is never rewritten.
  const compacted = out.map((m) =>
    m.role === "assistant" && m.content.length > 1_500 ? { ...m, content: slimAssistantCodeBlocks(m.content) } : m,
  );

  const turns = thread.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content }));
  const request = [...turns].reverse().find((m) => m.role === "user")?.content ?? "";
  const snapshotText = attachProject
    ? buildProjectSnapshotText(files as VirtualFile[], {
        budget: budget.snapshot,
        recent: pathsTouchedByLastAnswer(turns),
        request,
        history: buildProjectHistory(turns),
      })
    : null;
  const snapshotLen = snapshotText ? snapshotText.length : 0;

  // Still over budget? Fold the oldest turns (user+assistant pairs together so role alternation survives) into a
  // local summary, keeping the final user message.
  const dropped: ChatMessageInput[] = [];
  while ((totalOf(compacted) + snapshotLen > budget.total || compacted.length > MAX_HISTORY_MESSAGES) && compacted.length > 2) {
    const dropIndex = compacted[0]?.role === "system" ? 1 : 0;
    if (dropIndex >= compacted.length - 1) break;
    let dropCount = 1;
    if (compacted[dropIndex]?.role === "user" && compacted[dropIndex + 1]?.role === "assistant") {
      dropCount = 2;
    }
    if (dropIndex + dropCount > compacted.length - 1) dropCount = 1;
    dropped.push(...compacted.splice(dropIndex, dropCount));
  }

  if (dropped.length > 0) {
    const summary = summarizeDroppedTurns(dropped);
    const sysIdx = compacted.findIndex((m) => m.role === "system");
    if (sysIdx !== -1) {
      const sys = compacted[sysIdx]!;
      compacted[sysIdx] = { ...sys, content: `${sys.content}\n\n${summary}` };
    } else if (compacted.length > 0) {
      const first = compacted[0]!;
      compacted[0] = { ...first, role: "user", content: `${summary}\n\n${first.content}` };
    }
  }

  if (snapshotText) {
    // The snapshot rides in the user's last message when it fits (one message, roles still alternate); a big
    // project is split across several messages, each below the server's per-message cap.
    const parts = splitForMessageCap(snapshotText, MESSAGE_SOFT_LIMIT);
    const head = parts.slice(0, -1).map((content) => ({ role: "user" as const, content }));
    const tail = parts[parts.length - 1]!;
    const lastIndex = compacted.length - 1;
    const last = compacted[lastIndex];
    if (last && last.role === "user") {
      const combined = `${tail}${SNAPSHOT_JOIN}${last.content}`;
      if (combined.length <= MERGED_MESSAGE_LIMIT) {
        compacted.splice(lastIndex, 1, ...head, { ...last, content: combined });
        return compacted;
      }
    }
    compacted.splice(Math.max(lastIndex, 0), 0, ...head, { role: "user", content: tail });
  }
  return compacted;
}

export async function buildApiInputs(
  thread: Message[],
  attachmentMap: Map<string, Attachment>,
  provider: Provider,
  model: AIModel,
): Promise<ChatMessageInput[]> {
  let lastEditIdx = -1;
  for (let i = thread.length - 1; i >= 0; i -= 1) {
    if (thread[i]?.role === "user" && thread[i]?.editContext) {
      lastEditIdx = i;
      break;
    }
  }

  const out: ChatMessageInput[] = [];
  for (let idx = 0; idx < thread.length; idx += 1) {
    const message = thread[idx]!;
    if (message.role === "system") continue;
    if (message.role === "assistant" && !message.content.trim()) continue;
    const images: { mimeType: string; data: string }[] = [];
    const videos: { mimeType: string; data: string }[] = [];
    let extraText = "";
    for (const attachmentId of message.attachments) {
      const attachment = attachmentMap.get(attachmentId);
      if (!attachment) continue;
      if (attachment.kind === "image" && attachment.blob) {
        images.push({ mimeType: attachment.mimeType, data: await blobToBase64(attachment.blob) });
      } else if (attachment.kind === "video") {
        const nativeVideo =
          provider.apiFormat === "gemini" &&
          model.capabilities.includes("video") &&
          attachment.blob &&
          attachment.blob.size <= 18 * 1024 * 1024;
        if (nativeVideo && attachment.blob) {
          videos.push({ mimeType: attachment.mimeType, data: await blobToBase64(attachment.blob) });
        } else if (attachment.frames?.length) {
          for (const frame of attachment.frames) {
            const comma = frame.indexOf(",");
            if (comma > -1) images.push({ mimeType: "image/jpeg", data: frame.slice(comma + 1) });
          }
        }
      } else if (attachment.text) {
        extraText += `\n\n--- Attached file: ${attachment.name} ---\n${attachment.text}`;
      }
    }
    const baseContent = message.editContext
      ? formatElementEditApiContent(
          message,
          idx === lastEditIdx,
          idx === lastEditIdx ? findLatestProjectFilesInThread(thread, idx) : [],
        )
      : message.content;
    out.push({
      role: message.role,
      content: `${baseContent}${extraText}`.trim(),
      ...(images.length ? { images } : {}),
      ...(videos.length ? { videos } : {}),
    });
  }
  return compactForApi(out, thread, model);
}

// Best-effort flush when the tab is hidden or closed mid-stream. The
// debounced flushes already persist every ~1.5s; this catches the last chunk
// in between. Browsers may kill timers here, so it is intentionally fire-and-forget.
if (typeof window !== "undefined" && typeof document !== "undefined") {
  const flushIfHidden = () => {
    const state = useChatsStore.getState();
    if (!state.streaming) return;
    void flushPartialToDexie(() => useChatsStore.getState(), state.streaming.messageId);
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushIfHidden();
  });
  window.addEventListener("pagehide", flushIfHidden);
}

/**
 * Picks an interrupted reply up again by itself once the user is back (visible) and online. See lib/autoResume.
 * Defined before the store so the failure paths in it can note an interruption; it only reads the store lazily.
 */
const resumeCoordinator = new ResumeCoordinator({
  isVisible: () => typeof document === "undefined" || document.visibilityState === "visible",
  isOnline: () => typeof navigator === "undefined" || navigator.onLine !== false,
  isIdle: () => !useChatsStore.getState().streaming,
  stillRelevant: (chatId, messageId) => {
    const state = useChatsStore.getState();
    return state.activeChatId === chatId && state.messages.some((m) => m.id === messageId);
  },
  resume: (messageId) => useChatsStore.getState().continueMessage(messageId),
  setTimer: (callback, ms) => setTimeout(callback, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});

if (typeof window !== "undefined" && typeof document !== "undefined") {
  const nudge = () => {
    if (document.visibilityState === "visible") resumeCoordinator.nudge();
  };
  document.addEventListener("visibilitychange", nudge);
  window.addEventListener("online", nudge);
  window.addEventListener("pageshow", nudge);
}

export const useChatsStore = create<ChatsState>()((set, get) => ({
  chats: [],
  activeChatId: null,
  messages: [],
  attachments: [],
  streaming: null,
  statusMessage: "",
  loading: false,
  error: null,

  setStatusMessage: (statusMessage) => set({ statusMessage }),

  reset: () => {
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
    cancelPendingPartialFlush();
    set({
      chats: [],
      activeChatId: null,
      messages: [],
      attachments: [],
      streaming: null,
      statusMessage: "",
      loading: false,
      error: null,
    });
  },

  load: async () => {
    set({ loading: true });
    const rawChats = await listChats();
    // Prune any leftover empty draft chats (no messages and no title) that were
    // created before chats became lazy-on-first-send.
    const emptyIds: string[] = [];
    const chats: Chat[] = [];
    for (const chat of rawChats) {
      if (!chat.currentLeafId && !chat.title.trim()) {
        const msgCount = await db.messages.where("chatId").equals(chat.id).count();
        if (msgCount === 0) {
          emptyIds.push(chat.id);
          continue;
        }
      }
      chats.push(chat);
    }
    if (emptyIds.length > 0) {
      void Promise.all(emptyIds.map((id) => deleteChatCascade(id))).catch(() => undefined);
    }

    // Phase 3: `/` ALWAYS opens the clean Lobby (`activeChatId = null`).
    // Only `/c/:id` loads a specific conversation on startup/refresh/new tab!
    const routeChatId = parseChatIdFromPath();
    if (!routeChatId) {
      set({ chats, activeChatId: null, messages: [], attachments: [], loading: false });
      return;
    }

    let targetChat = chats.find((c) => c.id === routeChatId) ?? null;
    if (!targetChat) {
      const cloudDetail = await fetchCloudConversationDetail(routeChatId);
      if (cloudDetail?.conversation) {
        const hydratedMessages = cloudDetail.messages.map((m) => cloudDtoToMessage(m));
        const leaf = resumeLeaf(hydratedMessages);
        targetChat = { ...cloudDtoToChat(cloudDetail.conversation), currentLeafId: leaf };
        await db.chats.put(targetChat);
        if (hydratedMessages.length > 0) await db.messages.bulkPut(hydratedMessages);
        if (cloudDetail.artifacts.length > 0) {
          await db.versions.bulkPut(
            cloudDetail.artifacts.map(cloudDtoToArtifact).map(artifactToProjectVersion),
          );
        }
        chats.unshift(targetChat);
      }
    }

    if (targetChat) {
      const [rawMessages, attachments] = await Promise.all([
        getMessages(targetChat.id),
        db.attachments.where("chatId").equals(targetChat.id).toArray(),
      ]);
      const sortedRaw = [...rawMessages].sort((a, b) => a.createdAt - b.createdAt);
      const messages = await flagInterruptedMessages(sortedRaw, get().streaming?.messageId);
      set({ chats, activeChatId: targetChat.id, messages, attachments, loading: false });
    } else {
      navigateToLobby({ replace: true });
      set({ chats, activeChatId: null, messages: [], attachments: [], loading: false });
    }
  },

  refresh: async () => {
    // Never yank the message list out from under an in-flight reply; the
    // persistent flush keeps the DB copy fresh and the next refresh catches up.
    if (get().streaming) return;
    const rawChats = await listChats();
    const chats = rawChats.filter((chat) => chat.currentLeafId || chat.title.trim());
    const routeChatId = parseChatIdFromPath();
    const current = get().activeChatId ?? routeChatId;
    // Phase 3: If the user is in the `/` Lobby (`current === null`), KEEP them in the Lobby!
    const keep = current && chats.some((chat) => chat.id === current) ? current : null;
    if (keep) {
      const [rawMessages, attachments] = await Promise.all([
        getMessages(keep),
        db.attachments.where("chatId").equals(keep).toArray(),
      ]);
      const sortedRaw = [...rawMessages].sort((a, b) => a.createdAt - b.createdAt);
      const messages = await flagInterruptedMessages(sortedRaw, get().streaming?.messageId);
      set({ chats, activeChatId: keep, messages, attachments });
    } else {
      set({ chats, activeChatId: null, messages: [], attachments: [] });
    }
  },

  startNewChat: () => {
    if (get().streaming) get().stop();
    navigateToLobby({ replace: false });
    const currentId = get().activeChatId;
    const current = currentId ? get().chats.find((c) => c.id === currentId) : null;
    if (current && !current.currentLeafId && !current.title.trim() && get().messages.length === 0) {
      void deleteChatCascade(current.id).catch(() => undefined);
      set((state) => ({
        chats: state.chats.filter((c) => c.id !== current.id),
        activeChatId: null,
        messages: [],
        attachments: [],
        statusMessage: "",
        error: null,
        streaming: null,
      }));
      return;
    }
    set({
      activeChatId: null,
      messages: [],
      attachments: [],
      statusMessage: "",
      error: null,
      streaming: null,
    });
  },

  createChat: async (options) => {
    const settings = useSettingsStore.getState().settings;
    const providers = useProvidersStore.getState().providers;
    const localModels = useProvidersStore.getState().models;
    const serverModels = useCatalogStore.getState().providerModels;
    const allProviders = serverModels.length > 0 ? [...providers, serverProvider()] : providers;
    const models = serverModels.length > 0 ? [...localModels, ...serverModels] : localModels;
    const fallbackProvider = allProviders.find((p) => p.enabled);
    const fallbackModel = models.find((m) => m.providerId === fallbackProvider?.id && m.enabled && !m.locked);
    const now = Date.now();
    const chat: Chat = {
      id: uuidId(),
      title: "",
      systemPrompt: options?.systemPrompt ?? "",
      pinned: false,
      providerId: options?.providerId ?? fallbackProvider?.id,
      modelId: options?.modelId ?? fallbackModel?.id,
      params: defaultChatParams(),
      currentLeafId: null,
      createdAt: now,
      updatedAt: now,
    };
    await db.chats.put(chat);
    set((state) => ({
      chats: [chat, ...state.chats],
      activeChatId: chat.id,
      messages: [],
      attachments: [],
      statusMessage: "",
      error: null,
      streaming: null,
    }));
    return chat;
  },

  selectChat: async (id) => {
    if (get().streaming) get().stop();
    navigateToConversation(id);
    let [rawMessages, attachments] = await Promise.all([
      getMessages(id),
      db.attachments.where("chatId").equals(id).toArray(),
    ]);
    if (rawMessages.length === 0) {
      const cloudDetail = await fetchCloudConversationDetail(id);
      if (cloudDetail?.messages?.length) {
        const hydrated = cloudDetail.messages.map((m) => cloudDtoToMessage(m));
        await db.messages.bulkPut(hydrated);
        rawMessages = hydrated;
        if (cloudDetail.artifacts.length > 0) {
          await db.versions.bulkPut(
            cloudDetail.artifacts.map(cloudDtoToArtifact).map(artifactToProjectVersion),
          );
        }
      }
    }
    const sortedRaw = [...rawMessages].sort((a, b) => a.createdAt - b.createdAt);
    const messages = await flagInterruptedMessages(sortedRaw, get().streaming?.messageId);
    set({ activeChatId: id, messages, attachments, statusMessage: "", error: null });
  },

  deleteChat: async (id) => {
    if (get().streaming?.chatId === id) get().stop();
    await deleteChatCascade(id);
    void deleteCloudConversation(id);
    const remaining = get().chats.filter((c) => c.id !== id);
    set({ chats: remaining });
    if (get().activeChatId === id) {
      navigateToLobby({ replace: true });
      set({ activeChatId: null, messages: [], attachments: [], statusMessage: "" });
    }
  },

  renameChat: async (id, title) => {
    const chat = get().chats.find((c) => c.id === id);
    if (!chat) return;
    const next = { ...chat, title: title.trim() || chat.title, updatedAt: Date.now() };
    await db.chats.put(next);
    void patchCloudConversation(id, { title: next.title });
    set((state) => ({ chats: state.chats.map((c) => (c.id === id ? next : c)) }));
  },

  togglePin: async (id) => {
    const chat = get().chats.find((c) => c.id === id);
    if (!chat) return;
    const next = { ...chat, pinned: !chat.pinned, updatedAt: Date.now() };
    await db.chats.put(next);
    void patchCloudConversation(id, { pinned: next.pinned });
    set((state) => ({ chats: state.chats.map((c) => (c.id === id ? next : c)) }));
  },

  setSystemPrompt: async (prompt) => {
    const chat = get().chats.find((c) => c.id === get().activeChatId);
    if (!chat) return;
    const next = { ...chat, systemPrompt: prompt, updatedAt: Date.now() };
    await db.chats.put(next);
    set((state) => ({ chats: state.chats.map((c) => (c.id === chat.id ? next : c)) }));
  },

  setChatModel: async (providerId, modelId) => {
    const chat = get().chats.find((c) => c.id === get().activeChatId);
    if (!chat) return;
    const next = { ...chat, providerId, modelId, updatedAt: Date.now() };
    await db.chats.put(next);
    set((state) => ({ chats: state.chats.map((c) => (c.id === chat.id ? next : c)) }));
  },

  setParams: async (patch) => {
    const chat = get().chats.find((c) => c.id === get().activeChatId);
    if (!chat) return;
    const next = { ...chat, params: { ...chat.params, ...patch }, updatedAt: Date.now() };
    await db.chats.put(next);
    set((state) => ({ chats: state.chats.map((c) => (c.id === chat.id ? next : c)) }));
  },

  setChatPreviewEnabled: async (chatId, enabled) => {
    const chat = get().chats.find((c) => c.id === chatId);
    if (!chat || Boolean(chat.previewEnabled) === enabled) return;
    const next: Chat = { ...chat, previewEnabled: enabled, updatedAt: Date.now() };
    // Update store synchronously so the preview slider unlocks on frame 0
    // (immediately swipeable even while the model is still streaming).
    set((state) => ({ chats: state.chats.map((c) => (c.id === chatId ? next : c)) }));
    await db.chats.put(next);
  },

  send: async (text, options) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (get().streaming) return;
    resumeCoordinator.forget(); // a new message: the interrupted reply is no longer what the user is waiting for
    const auth = useAuthStore.getState();
    if (!auth.signedIn) {
      useUiStore.getState().setAuthGateOpen(true);
      set({ error: { kind: "auth", message: "error.signInRequired" } });
      return;
    }
    let chat = get().chats.find((c) => c.id === get().activeChatId);
    if (!chat) chat = await get().createChat();
    const target = resolveTarget(chat);
    if ("error" in target) {
      set({ error: { kind: "unknown", message: target.error } });
      return;
    }
    const { provider, model } = target;
    const now = Date.now();
    const referenced = new Set(get().messages.flatMap((m) => m.attachments));
    const pendingAttachments = get()
      .attachments.filter((attachment) => !referenced.has(attachment.id))
      .map((attachment) => attachment.id);
    const editContext = options?.editContext;
    const activeSkillMode = useUiStore.getState().skillMode;
    const langNow = useSettingsStore.getState().settings.lang === "fa" ? "fa" : "en";
    const statusMode = resolveStatusMode({ skillMode: activeSkillMode, prompt: trimmed, previewEnabled: chat.previewEnabled });

    // Phase 7: Reset previous status immediately & derive fresh status strictly from current user input!
    onUserSubmitStatus(get(), trimmed, langNow, statusMode);

    const userMessage: Message = {
      id: uuidId(),
      chatId: chat.id,
      role: "user",
      content: trimmed,
      status: "completed",
      // The tip of the conversation as the message tree says it is (the same rule the screen uses). The stored
      // `currentLeafId` can lag behind after a sync or a reload; attaching to it would drop the previous reply
      // from what the model is shown, while the screen still looked complete.
      parentId: resumeLeaf(get().messages, chat.currentLeafId),
      attachments: pendingAttachments,
      ...(editContext ? { editContext } : {}),
      createdAt: now,
    };
    const assistantMessage: Message = {
      id: uuidId(),
      chatId: chat.id,
      role: "assistant",
      content: "",
      status: "streaming",
      parentId: userMessage.id,
      attachments: [],
      providerId: provider.id,
      modelId: model.modelId,
      ...(provider.id === "router" ? { modelDisplayName: model.displayName } : {}),
      createdAt: now + 1,
    };
    const pinnedPreviewSkill = activeSkillMode === "website" || activeSkillMode === "game";
    const title = chat.title.trim() ? chat.title : deriveTitle(trimmed);
    const updatedChat: Chat = {
      ...chat,
      title,
      providerId: provider.id,
      modelId: model.id,
      currentLeafId: assistantMessage.id,
      previewEnabled:
        chat.previewEnabled ||
        Boolean(editContext) ||
        pinnedPreviewSkill ||
        (import.meta.env.DEV && model.id === DEMO_WEB_DESIGN_MODEL_ID) ||
        undefined,
      updatedAt: now,
    };
    await db.messages.bulkPut([userMessage, assistantMessage]);
    await db.chats.put(updatedChat);
    // Phase 3: Transition URL from `/` Lobby to `/c/:id` upon sending first message
    navigateToConversation(updatedChat.id);
    // Phase 1: Mirror conversation + user message + streaming placeholder to PostgreSQL.
    // Order matters: the prompt must be inserted BEFORE the assistant row. The
    // cloud lists messages by `created_at`, and inserting the assistant first made
    // it look older than its own question — every reload then resumed the thread
    // at the question and the finished reply was invisible (see `resumeLeaf`).
    void upsertCloudConversation(updatedChat, activeSkillMode).then(async () => {
      await upsertCloudMessage(updatedChat.id, userMessage, "completed");
      await upsertCloudMessage(updatedChat.id, assistantMessage, "streaming");
    });

    const messages = [...get().messages, userMessage, assistantMessage];
    set((state) => ({
      chats: state.chats.map((c) => (c.id === chat!.id ? updatedChat : c)),
      messages,
      error: null,
    }));

    const thread = buildThread(messages, userMessage.id);
    await get().streamInto(updatedChat, provider, model, thread, assistantMessage.id);
  },

  stop: () => {
    activeAbort?.abort();
  },

  regenerate: async (messageId) => {
    if (get().streaming) return;
    const chat = get().chats.find((c) => c.id === get().activeChatId);
    const targetMessage = get().messages.find((m) => m.id === messageId);
    if (!chat || !targetMessage || targetMessage.role !== "assistant") return;
    const target = resolveTarget(chat);
    if ("error" in target) {
      set({ error: { kind: "unknown", message: target.error } });
      return;
    }
    const assistant: Message = {
      id: uuidId(),
      chatId: chat.id,
      role: "assistant",
      content: "",
      status: "streaming",
      parentId: targetMessage.parentId,
      attachments: [],
      providerId: target.provider.id,
      modelId: target.model.modelId,
      ...(target.provider.id === "router" ? { modelDisplayName: target.model.displayName } : {}),
      createdAt: Date.now(),
    };
    await db.messages.put(assistant);
    const messages = [...get().messages, assistant];
    const updatedChat: Chat = { ...chat, currentLeafId: assistant.id, updatedAt: Date.now() };
    await db.chats.put(updatedChat);
    const parentThread = assistant.parentId ? buildThread(messages, assistant.parentId) : [];
    const lastPrompt = [...parentThread].reverse().find((m) => m.role === "user")?.content ?? "";
    const langNow = useSettingsStore.getState().settings.lang === "fa" ? "fa" : "en";
    const activeSkillMode = useUiStore.getState().skillMode;
    onUserSubmitStatus(
      get(),
      lastPrompt,
      langNow,
      resolveStatusMode({ skillMode: activeSkillMode, prompt: lastPrompt, previewEnabled: chat.previewEnabled }),
    );
    void upsertCloudMessage(chat.id, assistant, "streaming");
    set((state) => ({ messages, chats: state.chats.map((c) => (c.id === chat.id ? updatedChat : c)), error: null }));
    await get().streamInto(updatedChat, target.provider, target.model, parentThread, assistant.id);
  },

  continueMessage: async (messageId, options) => {
    if (get().streaming) return;
    resumeCoordinator.forget(messageId);
    const chat = get().chats.find((c) => c.id === get().activeChatId);
    const target = get().messages.find((m) => m.id === messageId);
    if (!chat || !target || target.role !== "assistant") return;
    const partial = target.content;
    // Phase 9: If interrupted before any tokens arrived, seamlessly Retry from prompt!
    if (!partial.trim()) {
      await get().regenerate(messageId);
      return;
    }
    const resolve = resolveTarget(chat);
    if ("error" in resolve) {
      set({ error: { kind: "unknown", message: resolve.error } });
      return;
    }
    // The thread the assistant was cut off against. The end of what it already wrote and a short instruction ride
    // along inside the user's own message (never persisted).
    const parentThread = target.parentId ? buildThread(get().messages, target.parentId) : [];
    const continuationThread = buildContinuationThread(parentThread, partial, chat.id);
    const cleared: Message = { ...target, error: undefined, stats: undefined };
    await db.messages.put(cleared);
    const contPrompt = [...parentThread].reverse().find((m) => m.role === "user")?.content ?? "";
    const langNow = useSettingsStore.getState().settings.lang === "fa" ? "fa" : "en";
    const activeSkillMode = useUiStore.getState().skillMode;
    onUserSubmitStatus(
      get(),
      contPrompt,
      langNow,
      resolveStatusMode({ skillMode: activeSkillMode, prompt: contPrompt, previewEnabled: chat.previewEnabled }),
    );
    set((state) => ({
      messages: state.messages.map((m) => (m.id === messageId ? cleared : m)),
      error: null,
    }));
    // An automatic continuation is part of a longer run that already holds the keep-alive and loops by itself.
    const stopKeepAlive = options?.auto ? null : startStreamKeepAlive();
    try {
      await get().streamOnce(chat, resolve.provider, resolve.model, continuationThread, messageId, {
        content: partial,
        reasoning: target.reasoning ?? "",
      });
      if (!options?.auto) await get().finishCutOffReply(messageId);
    } finally {
      stopKeepAlive?.();
    }
  },

  finishCutOffReply: async (messageId) => {
    for (let round = 0; round < MAX_AUTO_CONTINUES; round += 1) {
      if (get().streaming) return;
      const message = get().messages.find((m) => m.id === messageId);
      if (!message || !replyIsCutOff(message)) return;
      // The user went to another chat: do not keep spending on a reply they are no longer looking at.
      if (get().activeChatId !== message.chatId) return;
      const before = message.content.length;
      await get().continueMessage(messageId, { auto: true });
      const after = get().messages.find((m) => m.id === messageId);
      // No progress (the model repeated itself or returned nothing): stop instead of paying for more of it.
      if (!after || after.content.length - before < MIN_CONTINUATION_GROWTH) return;
    }
  },

  editAndResend: async (messageId, text) => {
    if (get().streaming) return;
    const chat = get().chats.find((c) => c.id === get().activeChatId);
    const original = get().messages.find((m) => m.id === messageId);
    if (!chat || !original || original.role !== "user" || !text.trim()) return;
    const target = resolveTarget(chat);
    if ("error" in target) {
      set({ error: { kind: "unknown", message: target.error } });
      return;
    }
    const now = Date.now();
    const langNow = useSettingsStore.getState().settings.lang === "fa" ? "fa" : "en";
    const activeSkillMode = useUiStore.getState().skillMode;
    onUserSubmitStatus(
      get(),
      text.trim(),
      langNow,
      resolveStatusMode({ skillMode: activeSkillMode, prompt: text.trim(), previewEnabled: chat.previewEnabled }),
    );
    const userMessage: Message = {
      ...original,
      id: uid("msg"),
      content: text.trim(),
      parentId: original.parentId,
      createdAt: now,
    };
    const assistant: Message = {
      id: uid("msg"),
      chatId: chat.id,
      role: "assistant",
      content: "",
      parentId: userMessage.id,
      attachments: [],
      providerId: target.provider.id,
      modelId: target.model.modelId,
      ...(target.provider.id === "router" ? { modelDisplayName: target.model.displayName } : {}),
      createdAt: now + 1,
    };
    await db.messages.bulkPut([userMessage, assistant]);
    const messages = [...get().messages, userMessage, assistant];
    const updatedChat: Chat = { ...chat, currentLeafId: assistant.id, updatedAt: now };
    await db.chats.put(updatedChat);
    set((state) => ({ messages, chats: state.chats.map((c) => (c.id === chat.id ? updatedChat : c)), error: null }));
    const thread = buildThread(messages, userMessage.id);
    await get().streamInto(updatedChat, target.provider, target.model, thread, assistant.id);
  },

  switchBranch: async (messageId, direction) => {
    const chat = get().chats.find((c) => c.id === get().activeChatId);
    const message = get().messages.find((m) => m.id === messageId);
    if (!chat || !message) return;
    const siblings = get()
      .messages.filter((m) => m.parentId === message.parentId && m.role === message.role)
      .sort((a, b) => a.createdAt - b.createdAt);
    if (siblings.length < 2) return;
    const index = siblings.findIndex((m) => m.id === message.id);
    const nextIndex = (index + direction + siblings.length) % siblings.length;
    const sibling = siblings[nextIndex];
    if (!sibling) return;
    const leaf = deepestLeaf(get().messages, sibling.id);
    const updatedChat = { ...chat, currentLeafId: leaf, updatedAt: Date.now() };
    await db.chats.put(updatedChat);
    set((state) => ({ chats: state.chats.map((c) => (c.id === chat.id ? updatedChat : c)) }));
  },

  deleteMessage: async (messageId) => {
    const chat = get().chats.find((c) => c.id === get().activeChatId);
    const message = get().messages.find((m) => m.id === messageId);
    if (!chat || !message) return;
    const doomed = new Set<string>([messageId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const m of get().messages) {
        if (m.parentId && doomed.has(m.parentId) && !doomed.has(m.id)) {
          doomed.add(m.id);
          changed = true;
        }
      }
    }
    await db.messages.bulkDelete([...doomed]);
    const remaining = get().messages.filter((m) => !doomed.has(m.id));
    let leaf = chat.currentLeafId;
    if (!leaf || doomed.has(leaf)) {
      leaf = message.parentId ? deepestLeaf(remaining, message.parentId) : lastLeaf(remaining);
    }
    const updatedChat = { ...chat, currentLeafId: leaf, updatedAt: Date.now() };
    await db.chats.put(updatedChat);
    set((state) => ({
      messages: remaining,
      chats: state.chats.map((c) => (c.id === chat.id ? updatedChat : c)),
    }));
  },

  addFiles: async (files) => {
    let chat = get().chats.find((c) => c.id === get().activeChatId);
    if (!chat) chat = await get().createChat();
    const target = resolveTarget(chat);
    const model = "error" in target ? null : target.model;
    const provider = "error" in target ? null : target.provider;
    const result: { added: number; errors: string[] } = { added: 0, errors: [] };
    const created: Attachment[] = [];
    for (const file of files) {
      const isImage = file.type.startsWith("image/");
      const isVideo = file.type.startsWith("video/");
      if (isImage && model && !model.capabilities.includes("vision")) {
        result.errors.push("attach.visionRequired");
        continue;
      }
      if (isVideo && model && !model.capabilities.includes("vision")) {
        result.errors.push("attach.visionRequired");
        continue;
      }
      try {
        const processed = await processFile(file, {
          preferNativeVideo: provider?.apiFormat === "gemini" && !!model?.capabilities.includes("video"),
        });
        const attachment: Attachment = {
          id: uid("att"),
          chatId: chat.id,
          name: processed.name,
          mimeType: processed.mimeType,
          size: processed.size,
          kind: processed.kind,
          width: processed.width,
          height: processed.height,
          durationSec: processed.durationSec,
          blob: processed.blob,
          text: processed.text,
          frames: processed.frames,
          createdAt: Date.now(),
        };
        await db.attachments.put(attachment);
        created.push(attachment);
        result.added += 1;
        if (processed.warning === "PDF text extracted") result.errors.push("attach.pdfExtract");
        if (processed.warning?.includes("frames extracted")) {
          result.errors.push("attach.videoFrames:" + String(processed.frames?.length ?? 0));
        }
      } catch (err) {
        result.errors.push(err instanceof Error ? err.message : "attach.unsupported");
      }
    }
    if (created.length) set((state) => ({ attachments: [...state.attachments, ...created] }));
    return result;
  },

  removeAttachment: async (id) => {
    await db.attachments.delete(id);
    set((state) => ({ attachments: state.attachments.filter((a) => a.id !== id) }));
  },

  clearError: () => set({ error: null }),

  streamInto: async (chat, provider, model, thread, assistantId, seed) => {
    const stopKeepAlive = startStreamKeepAlive();
    try {
      await get().streamOnce(chat, provider, model, thread, assistantId, seed);
      // The model may have stopped at its length limit, or the connection may have ended inside a file. Finish the
      // reply instead of storing half a page as a finished answer.
      await get().finishCutOffReply(assistantId);
    } finally {
      stopKeepAlive();
    }
  },

  streamOnce: async (chat, provider, model, thread, assistantId, seed) => {
    const seedContent = seed?.content ?? "";
    const seedReasoning = seed?.reasoning ?? "";
    // A build or an edit needs room for a whole page; plain chat keeps the user's setting. (4096 tokens cut every
    // "login form plus chat room" reply off in the middle of a file.)
    const outputParams: ChatParams = {
      ...chat.params,
      maxTokens: buildOutputBudget(chat.params.maxTokens, isBuildTurn(thread)),
    };
    const auth = useAuthStore.getState();
    if (!auth.signedIn) {
      useUiStore.getState().setAuthGateOpen(true);
      set({ error: { kind: "auth", message: "error.signInRequired" } });
      return;
    }
    if (auth.profile?.status === "blocked") {
      set({ error: { kind: "auth", message: "error.accountBlocked" } });
      return;
    }
    if (import.meta.env.DEV && auth.profile) {
      const { checkDevUserBlocked } = await import("@/lib/devAdminMock");
      if (await checkDevUserBlocked(auth.profile.id, auth.profile.email)) {
        set({ error: { kind: "auth", message: "error.accountBlocked" } });
        return;
      }
    }
    const isSiteSelection = isCreditSiteProvider(provider.id);
    if (isSiteSelection && auth.profile && auth.profile.credits <= 0) {
      set({ statusMessage: "", error: { kind: "rate-limit", message: "error.creditsExhausted" } });
      return;
    }

    // Cache current access token so synchronous `beforeunload`/`pagehide` can send an interrupt beacon
    void currentAccessToken()
      .then((tok) => {
        activeStreamAccessToken = tok;
      })
      .catch(() => {
        activeStreamAccessToken = null;
      });

    // Dev-only local mock chat: simulates a smooth ~3s streamed reply without
    // calling any AI API so the real-time credit drain UI can be previewed.
    if (provider.id === DEMO_PROVIDER_ID && import.meta.env.DEV) {
      const controller = new AbortController();
      activeAbort = controller;
      const startedAt = Date.now();
      set({
        streaming: {
          chatId: chat.id,
          messageId: assistantId,
          content: seedContent,
          reasoning: seedReasoning,
          startedAt,
          consumesCredits: true,
        },
        error: null,
      });

      const lastUser = [...thread].reverse().find((m) => m.role === "user")?.content.trim() ?? "";
      const isPersian = /[\u0600-\u06FF]/.test(lastUser);
      const quote = lastUser.length > 60 ? `${lastUser.slice(0, 60)}…` : lastUser;
      const remainingAfter = Math.max(0, (auth.profile?.credits ?? 1) - 1);

      const activeSkillMode = useUiStore.getState().skillMode;
      const attachmentMap = new Map(get().attachments.map((a) => [a.id, a]));
      const intentMessages = buildIntentMessages(thread, attachmentMap);

      const isWebDesignMock = model.id === DEMO_WEB_DESIGN_MODEL_ID;
      // Local routing fallback: explicit game/website keywords in the latest
      // user turns (used only when the backend classifier is unreachable or
      // itself fell back, so a plain "برام یک بازی بساز" still builds a game).
      const heuristicSkill = inferSkillFromMessages(intentMessages);
      // Query the backend skill classifier so DEV mock testing demonstrates
      // category routing (Auto & Manual) with the external skills registry.
      const effectiveMode =
        isWebDesignMock && activeSkillMode === "auto" && heuristicSkill !== "game"
          ? "website"
          : activeSkillMode;
      const backendIntent = await checkBackendPreviewIntent(
        intentMessages,
        controller.signal,
        effectiveMode,
      );
      // Trust the classifier unless it failed and only returned its safe
      // fallback (source === "fallback"); in that case (or when the endpoint
      // is unreachable) use the local keyword heuristic, mirroring how the
      // website pipeline already routes the demo build model.
      const backendSkill =
        backendIntent && backendIntent.source !== "fallback" ? backendIntent.skillId : undefined;
      const resolvedSkill: SkillId =
        backendSkill ??
        (activeSkillMode === "auto" ? heuristicSkill : null) ??
        (isWebDesignMock ? "website" : "chat");
      const resolvedSourcesCount = 0;
      set((state) =>
        state.streaming && state.streaming.messageId === assistantId
          ? {
              streaming: {
                ...state.streaming,
                skillId: resolvedSkill,
                skillSourcesCount: resolvedSourcesCount,
              },
            }
          : state,
      );

      const needsPreview = Boolean(
        resolvedSkill === "website" ||
          resolvedSkill === "game" ||
          backendIntent?.needsPreview ||
          chat.previewEnabled,
      );
      if (needsPreview) {
        void get().setChatPreviewEnabled(chat.id, true);
      }

      const uiLang = useSettingsStore.getState().settings.lang;
      const usePersian = isPersian || uiLang === "fa";

      const loginSteps = usePersian
        ? [
            "ساخت ساختار پایه صفحه (index.html)",
            "طراحی کارت شیشه‌ای و استایل ریسپانسیو",
            "ساخت فیلدهای ایمیل، رمز عبور و دکمه نمایش رمز",
            "افزودن اعتبارسنجی تعاملی و پیام وضعیت ورود",
          ]
        : [
            "Creating page structure (index.html)",
            "Styling glassmorphic card & responsive layout",
            "Building email, password & visibility toggle fields",
            "Adding interactive validation & login feedback",
          ];

      const loginPlanBlock = `<plan>\n${loginSteps.map((s) => `- ${s}`).join("\n")}\n</plan>`;

      const demoLoginFormCode = `${loginPlanBlock}\n\n\`\`\`html index.html
<!-- @step: ${loginSteps[0]} -->
<!doctype html>
<html lang="${usePersian ? "fa" : "en"}" dir="${usePersian ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${usePersian ? "فرم ورود — پیش‌نمایش" : "Sign In — Preview"}</title>
<!-- @step: ${loginSteps[1]} -->
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{
    min-height:100vh;display:grid;place-items:center;padding:20px;
    background:radial-gradient(circle at 20% 10%,#2b1d5e 0%,#0b0d1a 55%,#070811 100%);
    color:#f3f6ff;font-family:Inter,system-ui,-apple-system,sans-serif;
  }
  .card{
    width:min(380px,100%);padding:28px 24px;border-radius:22px;
    background:rgba(255,255,255,.06);
    border:1px solid rgba(255,255,255,.13);
    box-shadow:0 24px 60px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.16);
    backdrop-filter:blur(18px);
  }
  .badge{
    display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;
    background:rgba(139,92,246,.18);color:#c4b5fd;font-size:11px;font-weight:600;margin-bottom:14px;
  }
  h1{font-size:22px;font-weight:700;letter-spacing:-.02em;margin-bottom:6px}
  .sub{font-size:13px;color:rgba(243,246,255,.65);margin-bottom:22px;line-height:1.5}
  label{display:block;font-size:12px;font-weight:500;color:rgba(243,246,255,.82);margin-bottom:6px}
  .field{margin-bottom:14px;position:relative}
  input[type=email],input[type=password],input[type=text]{
    width:100%;height:42px;padding:0 14px;border-radius:12px;
    border:1px solid rgba(255,255,255,.14);background:rgba(10,12,24,.65);
    color:#fff;font-size:14px;outline:none;transition:border-color .2s,box-shadow .2s;
  }
  input:focus{border-color:#8b5cf6;box-shadow:0 0 0 3px rgba(139,92,246,.22)}
  .pw-wrap{position:relative}
  .pw-wrap input{padding-inline-end:64px}
  .toggle{
    position:absolute;inset-inline-end:8px;top:50%;transform:translateY(-50%);
    border:0;background:transparent;color:#a5b4fc;font-size:12px;font-weight:600;
    padding:4px 8px;border-radius:8px;cursor:pointer;
  }
  .row{display:flex;align-items:center;justify-content:space-between;margin:10px 0 18px;font-size:12.5px;color:rgba(243,246,255,.72)}
  .row label{display:inline-flex;align-items:center;gap:7px;margin:0;cursor:pointer}
  .row a{color:#c4b5fd;text-decoration:none}
  .btn{
    width:100%;height:44px;border:0;border-radius:13px;
    background:linear-gradient(135deg,#7c5cff,#5b3df5);color:#fff;
    font-size:14px;font-weight:600;cursor:pointer;
    box-shadow:0 10px 26px rgba(124,92,255,.38);transition:transform .15s,filter .15s;
  }
  .btn:active{transform:scale(.98)}
  .status{
    margin-top:14px;min-height:20px;font-size:12.5px;text-align:center;
    color:#6ee7b7;font-weight:500;
  }
</style>
</head>
<body>
  <!-- @step: ${usePersian ? "ساخت فیلدهای ایمیل، رمز عبور و دکمه نمایش رمز" : "Building email, password & visibility toggle fields"} -->
  <form class="card" id="loginForm" novalidate>
    <div class="badge">${usePersian ? "پیش‌نمایش طراحی وب" : "Web Design Preview"}</div>
    <h1>${usePersian ? "خوش برگشتی" : "Welcome back"}</h1>
    <p class="sub">${usePersian ? "برای ورود به فضای کاری، اطلاعات حسابت را وارد کن." : "Sign in to continue to your workspace."}</p>
    <div class="field">
      <label for="email">${usePersian ? "ایمیل" : "Email"}</label>
      <input id="email" type="email" placeholder="you@example.com" dir="ltr" required />
    </div>
    <div class="field">
      <label for="pw">${usePersian ? "رمز عبور" : "Password"}</label>
      <div class="pw-wrap">
        <input id="pw" type="password" placeholder="••••••••" dir="ltr" required />
        <button type="button" class="toggle" id="togglePw">${usePersian ? "نمایش" : "Show"}</button>
      </div>
    </div>
    <div class="row">
      <label><input type="checkbox" id="rem" checked /> ${usePersian ? "مرا به خاطر بسپار" : "Remember me"}</label>
      <a href="#" id="forgot">${usePersian ? "فراموشی رمز؟" : "Forgot password?"}</a>
    </div>
    <button class="btn" type="submit">${usePersian ? "ورود به حساب" : "Sign in"}</button>
    <div class="status" id="status" role="status"></div>
  </form>
  <!-- @step: ${usePersian ? "افزودن اعتبارسنجی تعاملی و پیام وضعیت ورود" : "Adding interactive validation & login feedback"} -->
  <script>
    const pw = document.getElementById("pw");
    const toggle = document.getElementById("togglePw");
    const status = document.getElementById("status");
    const isFa = ${usePersian ? "true" : "false"};
    toggle.onclick = () => {
      const show = pw.type === "password";
      pw.type = show ? "text" : "password";
      toggle.textContent = show ? (isFa ? "مخفی" : "Hide") : (isFa ? "نمایش" : "Show");
    };
    document.getElementById("forgot").onclick = (e) => {
      e.preventDefault();
      status.style.color = "#c4b5fd";
      status.textContent = isFa ? "لینک بازیابی رمز ارسال شد (آزمایشی)." : "Password reset link sent (demo).";
    };
    document.getElementById("loginForm").onsubmit = (e) => {
      e.preventDefault();
      const email = document.getElementById("email").value.trim();
      if (!email || !pw.value) {
        status.style.color = "#fda4af";
        status.textContent = isFa ? "لطفاً ایمیل و رمز عبور را وارد کن." : "Please enter both email and password.";
        return;
      }
      status.style.color = "#6ee7b7";
      status.textContent = isFa ? "با موفقیت وارد شدی (" + email + ") ✓" : "Signed in as " + email + " ✓";
    };
  </script>
</body>
</html>
\`\`\``;

      const demoPreviewCode =
        resolvedSkill === "game"
          ? `<plan>
- ${usePersian ? "ساخت بوم ریسپانسیو و نورپردازی فضا" : "Set up HiDPI canvas & atmospheric lighting"}
- ${usePersian ? "پیاده‌سازی حرکت نرم بازیکن با کیبورد و لمس" : "Implement smooth keyboard & touch controls"}
- ${usePersian ? "افزودن موانع، ذرات برخورد و امتیاز زنده" : "Add obstacles, particle bursts & live scoring"}
</plan>

\`\`\`html index.html
<!-- @step: ${usePersian ? "ساخت بوم ریسپانسیو و نورپردازی فضا" : "Set up HiDPI canvas & atmospheric lighting"} -->
<!doctype html>
<html lang="${usePersian ? "fa" : "en"}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,user-scalable=no" />
<title>${usePersian ? "بازی فضایی — پیش‌نمایش" : "Orbit Dodge — Game Studio"}</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0;user-select:none;-webkit-user-select:none}
  body{min-height:100vh;overflow:hidden;background:#070914;color:#eef2ff;font-family:Inter,system-ui,sans-serif;display:grid;place-items:center}
  canvas{display:block;width:100vw;height:100vh;touch-action:none}
  .hud{position:fixed;top:14px;inset-inline:16px;display:flex;justify-content:space-between;align-items:center;pointer-events:none;font-size:13px;font-weight:600}
  .pill{padding:6px 12px;border-radius:999px;background:rgba(15,18,36,.72);border:1px solid rgba(255,255,255,.14);backdrop-filter:blur(10px)}
  .overlay{position:fixed;inset:0;display:grid;place-items:center;background:rgba(7,9,20,.65);backdrop-filter:blur(8px)}
  .panel{width:min(320px,88vw);padding:24px;border-radius:20px;background:rgba(18,22,42,.92);border:1px solid rgba(255,255,255,.14);text-align:center}
  h1{font-size:20px;margin-bottom:6px}
  p{font-size:12.5px;color:rgba(238,242,255,.68);margin-bottom:18px;line-height:1.5}
  button{width:100%;height:42px;border:0;border-radius:12px;background:linear-gradient(135deg,#6366f1,#4f46e5);color:#fff;font-weight:600;cursor:pointer}
</style>
</head>
<body>
  <canvas id="c"></canvas>
  <div class="hud">
    <div class="pill" id="scoreHud">0</div>
    <div class="pill" id="bestHud">Best: 0</div>
  </div>
  <div class="overlay" id="ov">
    <div class="panel">
      <h1 id="ovTitle">${usePersian ? "فرار مداری" : "Orbit Dodge"}</h1>
      <p id="ovSub">${usePersian ? "انگشت یا موس را بکشید (یا کلیدهای چپ/راست) و از شهاب‌ها جاخالی بدهید." : "Drag anywhere or use Left/Right arrows to dodge incoming meteors."}</p>
      <button id="startBtn">${usePersian ? "شروع بازی" : "Play"}</button>
    </div>
  </div>
  <script>
    const c = document.getElementById("c"), ctx = c.getContext("2d");
    const ov = document.getElementById("ov"), scoreHud = document.getElementById("scoreHud"), bestHud = document.getElementById("bestHud");
    let w = 0, h = 0, dpr = Math.min(2, window.devicePixelRatio || 1);
    function resize(){ w = innerWidth; h = innerHeight; c.width = w*dpr; c.height = h*dpr; ctx.setTransform(dpr,0,0,dpr,0,0); }
    resize(); addEventListener("resize", resize);
    // @step: ${usePersian ? "پیاده‌سازی حرکت نرم بازیکن با کیبورد و لمس" : "Implement smooth keyboard & touch controls"}
    let running = false, score = 0, best = Number(localStorage.getItem("oh_orbit_best")||0);
    bestHud.textContent = "Best: " + best;
    const ship = { x: 0, tx: 0, y: 0, r: 14 };
    const keys = { left: false, right: false };
    let rocks = [], parts = [], stars = Array.from({length:60},()=>({x:Math.random()*1200,y:Math.random()*900,s:Math.random()*2+0.5}));
    addEventListener("keydown", e => { if(e.key==="ArrowLeft"||e.key==="a") keys.left=true; if(e.key==="ArrowRight"||e.key==="d") keys.right=true; });
    addEventListener("keyup", e => { if(e.key==="ArrowLeft"||e.key==="a") keys.left=false; if(e.key==="ArrowRight"||e.key==="d") keys.right=false; });
    c.addEventListener("pointermove", e => { if(running) ship.tx = e.clientX; });
    c.addEventListener("pointerdown", e => { if(running) ship.tx = e.clientX; });
    // @step: ${usePersian ? "افزودن موانع، ذرات برخورد و امتیاز زنده" : "Add obstacles, particle bursts & live scoring"}
    function start(){ running = true; score = 0; rocks = []; parts = []; ship.x = w/2; ship.tx = w/2; ship.y = h - 78; ov.style.display = "none"; }
    document.getElementById("startBtn").onclick = start;
    let last = performance.now(), spawn = 0;
    function loop(now){
      const dt = Math.min(0.05, (now - last)/1000); last = now;
      ctx.fillStyle = "#070914"; ctx.fillRect(0,0,w,h);
      for(const s of stars){ s.y += (30 + s.s*25)*dt; if(s.y > h){ s.y = -4; s.x = Math.random()*w; } ctx.fillStyle = "rgba(199,210,254,"+(0.25+s.s*0.2)+")"; ctx.fillRect(s.x%w,s.y,s.s,s.s); }
      if(running){
        if(keys.left) ship.tx -= 380*dt; if(keys.right) ship.tx += 380*dt;
        ship.tx = Math.max(22, Math.min(w-22, ship.tx)); ship.x += (ship.tx - ship.x) * Math.min(1, dt*14); ship.y = h - 78;
        score += dt * 15; scoreHud.textContent = Math.floor(score);
        spawn -= dt; if(spawn <= 0){ spawn = Math.max(0.22, 0.72 - score*0.002); rocks.push({x:20+Math.random()*(w-40),y:-24,r:12+Math.random()*16,vy:180+Math.random()*160+score*0.6}); }
        for(let i=rocks.length-1;i>=0;i--){
          const r = rocks[i]; r.y += r.vy*dt;
          const g = ctx.createRadialGradient(r.x-r.r*0.3,r.y-r.r*0.3,2,r.x,r.y,r.r);
          g.addColorStop(0,"#fda4af"); g.addColorStop(1,"#9f1239");
          ctx.beginPath(); ctx.fillStyle=g; ctx.arc(r.x,r.y,r.r,0,Math.PI*2); ctx.fill();
          if(Math.hypot(r.x-ship.x,r.y-ship.y) < r.r + ship.r - 3){
            running = false; best = Math.max(best, Math.floor(score)); localStorage.setItem("oh_orbit_best", String(best));
            bestHud.textContent = "Best: " + best;
            document.getElementById("ovTitle").textContent = "Score: " + Math.floor(score);
            ov.style.display = "grid";
          }
          if(r.y > h + 40) rocks.splice(i,1);
        }
        const glow = ctx.createRadialGradient(ship.x,ship.y,2,ship.x,ship.y,30);
        glow.addColorStop(0,"rgba(129,140,248,.65)"); glow.addColorStop(1,"rgba(129,140,248,0)");
        ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(ship.x,ship.y,30,0,Math.PI*2); ctx.fill();
        ctx.fillStyle = "#e0e7ff"; ctx.beginPath(); ctx.moveTo(ship.x,ship.y-16); ctx.lineTo(ship.x-12,ship.y+12); ctx.lineTo(ship.x+12,ship.y+12); ctx.closePath(); ctx.fill();
      }
      requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
  </script>
</body>
</html>
\`\`\``
          : demoLoginFormCode;

      const demoReply =
        resolvedSkill === "game"
          ? usePersian
            ? `دارم یک **بازی آرکید روان و ریسپانسیو** با نورپردازی و کنترل هم‌زمان لمسی و کیبورد برات می‌سازم.\n\n${demoPreviewCode}\n\nبازی آماده است! روی کارت بالا کلیک کن یا صفحه رو به چپ ورق بزن تا همین الان بازی کنی.`
            : `Building a smooth, responsive **Arcade Game** with lighting and dual keyboard/touch controls.\n\n${demoPreviewCode}\n\nYour game is ready! Tap the preview card above or swipe left to play.`
          : resolvedSkill === "website" || needsPreview
            ? usePersian
              ? `حتماً! دارم یک **فرم ورود مدرن و تعاملی** با طراحی شیشه‌ای و قابلیت نمایش/مخفی کردن رمز عبور برات می‌سازم.\n\n${demoPreviewCode}\n\nفرم ورود آماده شد! برای دیدن و تست کردنش روی کارت بالا کلیک کن یا صفحه رو به سمت چپ ورق بزن.`
              : `Sure! I'm building a modern, interactive **Login Form** with a glassmorphic card and show/hide password toggle.\n\n${demoPreviewCode}\n\nYour login form is ready! Click the preview card above or swipe left to try it out.`
            : resolvedSkill === "deep_thinking"
              ? usePersian
                ? `### تحلیل عمیق\n\nاسکیل **تفکر عمیق** (\`deep-thinking\`) برای «${quote || "موضوع"}» فعال شد.\n\nدر اتصال به مدل هوش مصنوعی واقعی، چارچوب تحلیل از اصول اول و مقایسه trade-offها به‌صورت خودکار در کانتکست مدل بارگذاری می‌شود.`
                : `### Deep Thinking\n\nThe **Deep Thinking** (\`deep-thinking\`) skill was selected for "${quote || "your query"}".\n\nWhen connected to a real AI model, the structured first-principles reasoning skill is loaded into context automatically.`
              : usePersian
                ? `پیام «${quote || "تست"}» توسط اسکیل **چت طبیعی** دریافت شد.\n\nاین یک پاسخ آزمایشی محلی بدون اتصال به API هوش مصنوعی است تا مصرف زنده‌ی کریدیت (باقیمانده پس از این پیام: **${remainingAfter}**) و تشخیص خودکار اسکیل در بکند را ببینید.`
                : `Your message ("${quote || "Test"}") was routed to the **Natural Chat** skill.\n\nThis is a local preview reply (no external AI API call) so you can test live credit drain (**${remainingAfter} credits** remaining after this reply) and backend skill routing.`;

      const chunks = demoReply.match(needsPreview ? /.{1,48}/gs : /.{1,6}/gs) ?? [demoReply];
      try {
        for (const chunk of chunks) {
          if (controller.signal.aborted) break;
          await new Promise<void>((resolve) => {
            const timer = window.setTimeout(resolve, 48);
            controller.signal.addEventListener(
              "abort",
              () => {
                window.clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
          });
          if (controller.signal.aborted) break;
          set((state) => {
            if (!state.streaming || state.streaming.messageId !== assistantId) return state;
            return {
              streaming: {
                ...state.streaming,
                content: state.streaming.content + chunk,
              },
            };
          });
          schedulePartialFlush(get, assistantId);
        }

        const finalContent = get().streaming?.content || "";
        const persisted = get().messages.find((m) => m.id === assistantId);
        const wasAborted = controller.signal.aborted;
        const finished: Message = {
          ...(persisted ?? {
            id: assistantId,
            chatId: chat.id,
            role: "assistant",
            parentId: null,
            attachments: [],
            createdAt: startedAt,
          }),
          providerId: provider.id,
          modelId: model.modelId,
          skillId: resolvedSkill,
          ...(resolvedSourcesCount > 0 ? { skillSourcesCount: resolvedSourcesCount } : {}),
          content: finalContent,
          status: wasAborted ? "interrupted" : "completed",
          ...(wasAborted
            ? { error: { kind: "unknown" as ErrorKind, message: "error.interrupted" } }
            : {
                stats: {
                  latencyMs: Date.now() - startedAt,
                  tokensIn: estimateMessages(thread),
                  tokensOut: estimateTokens(finalContent),
                  finishReason: "stop",
                },
                error: undefined,
              }),
        };
        await db.messages.put(finished);
        void upsertCloudMessage(chat.id, finished, finished.status);
        if (!wasAborted && finalContent) {
          void autoVersionIfCode(chat.id, assistantId, finished.content, thread);
          // Phase 8: Settle credit STRICTLY upon 100% stream completion!
          useAuthStore.getState().consumeLocalCredit(1);
          if (auth.profile) {
            void import("@/lib/devAdminMock").then(({ recordDevUserMessage }) =>
              recordDevUserMessage({
                userId: auth.profile!.id,
                email: auth.profile!.email,
                displayName: auth.profile!.displayName,
                modelName: model.displayName,
                providerName: "OpenHarnex",
                source: "default",
                tokens: (finished.stats?.tokensIn ?? 0) + (finished.stats?.tokensOut ?? 0),
              }),
            );
          }
        }
        set((state) => ({
          messages: state.messages.map((m) => (m.id === assistantId ? finished : m)),
          streaming: null,
          statusMessage: "",
          error: null,
        }));
      } finally {
        cancelPendingPartialFlush();
        activeAbort = null;
      }
      return;
    }

    // -------------------------------------------------------------------------
    // Free Model Router execution (Round-robin + 3-attempt pre-stream failover,
    // no mid-stream restart once streaming output begins)
    // -------------------------------------------------------------------------
    if (provider.id === "router" && isRouterSelectionId(model.id)) {
      const routerId = parseRouterSelectionId(model.id)!;
      const routersState = useRoutersStore.getState();
      const allProviders = useProvidersStore.getState().providers;
      const allModels = useProvidersStore.getState().models;
      const combined = buildCombinedRouters(
        routersState.publicRouters,
        routersState.localRouters,
        allProviders,
        allModels,
      );
      const router = combined.find((r) => r.id === routerId);
      if (!router || router.activeMemberCount === 0) {
        const persisted = get().messages.find((m) => m.id === assistantId);
        if (persisted) {
          const failed: Message = {
            ...persisted,
            status: "error",
            error: { kind: "unknown", message: "router.disabledEmpty" },
          };
          await db.messages.put(failed);
          void upsertCloudMessage(chat.id, failed, failed.status);
          set((state) => ({
            messages: state.messages.map((m) => (m.id === assistantId ? failed : m)),
            streaming: null,
            error: { kind: "unknown", message: "router.disabledEmpty" },
          }));
        } else {
          set({ streaming: null, error: { kind: "unknown", message: "router.disabledEmpty" } });
        }
        return;
      }

      const attachmentMap = new Map(get().attachments.map((a) => [a.id, a]));
      const controller = new AbortController();
      activeAbort = controller;
      const startedAt = Date.now();
      let emitted = false;
      const routerConsumesCredits =
        router.billingSource === "site" && router.ownerScope === "public";
      set({
        streaming: {
          chatId: chat.id,
          messageId: assistantId,
          content: seedContent,
          reasoning: seedReasoning,
          startedAt,
          consumesCredits: routerConsumesCredits,
        },
        error: null,
      });

      const routerSanitizer = createStreamSafetySanitizer(seedContent);
      const makeDeltaHandler = (onFirstDelta?: () => void) => (delta: { text?: string; reasoning?: string }) => {
        if (!delta.text && !delta.reasoning) return;
        if (!emitted) {
          emitted = true;
          onFirstDelta?.();
        }
        const sanitizedContent = delta.text ? routerSanitizer.push(delta.text) : undefined;
        set((state) => {
          if (!state.streaming || state.streaming.messageId !== assistantId) return state;
          return {
            streaming: {
              ...state.streaming,
              content: sanitizedContent !== undefined ? sanitizedContent : state.streaming.content,
              reasoning: state.streaming.reasoning + (delta.reasoning ?? ""),
              liveStatus: routerSanitizer.getLiveStatus() ?? state.streaming.liveStatus ?? null,
            },
          };
        });
        schedulePartialFlush(get, assistantId);
      };

      // Server-backed router (public admin router or server-stored user router)
      if (router.source === "server") {
        try {
          const inputs = await buildApiInputs(thread, attachmentMap, provider, model);
          const codeState = await resolveLatestCodeState(chat.id, thread);
          const baseWithSystem = chat.systemPrompt.trim()
            ? [{ role: "system" as const, content: chat.systemPrompt.trim() }, ...inputs]
            : inputs;
          const withSystem = enrichChatInputsWithCodeState(baseWithSystem, codeState);
          const activeSkillMode = useUiStore.getState().skillMode;
          const result = await streamServerChat({
            modelId: routerId,
            routerId,
            messages: withSystem.map((m) => ({ role: m.role, content: m.content })),
            params: outputParams,
            skillMode: activeSkillMode,
            continueInFence: endsInsideCodeFence(seedContent),
            signal: controller.signal,
            onDelta: makeDeltaHandler(),
            onPreviewIntent: (enabled) => {
              if (enabled) void get().setChatPreviewEnabled(chat.id, true);
            },
            onSkillResolved: (skillId, sourcesCount) => {
              set((state) =>
                state.streaming && state.streaming.messageId === assistantId
                  ? { streaming: { ...state.streaming, skillId, skillSourcesCount: sourcesCount } }
                  : state,
              );
            },
          });
          const persisted = get().messages.find((m) => m.id === assistantId);
          const sanitizedContent = routerSanitizer.finalize(result.text);
          const finalReasoning = result.reasoning || get().streaming?.reasoning || "";
          const finalContent =
            sanitizedContent ||
            (!controller.signal.aborted && finalReasoning.trim()
              ? sanitizeScratchpadLeakage(finalReasoning.trim(), { isStreaming: false })
              : "");
          if (result.previewIntent || (finalContent && looksLikeWebProject(finalContent))) {
            void get().setChatPreviewEnabled(chat.id, true);
          }
          const finished: Message = {
            ...(persisted ?? {
              id: assistantId,
              chatId: chat.id,
              role: "assistant",
              parentId: null,
              attachments: [],
              createdAt: startedAt,
            }),
            providerId: "router",
            modelId: model.id,
            modelDisplayName: router.name,
            ...(result.skillId ? { skillId: result.skillId } : {}),
            ...(result.skillSourcesCount ? { skillSourcesCount: result.skillSourcesCount } : {}),
            content: finalContent,
            reasoning: finalReasoning || undefined,
            // Never inherit the placeholder's `streaming`: a finished reply left
            // as `streaming` is exactly what the loader converts into
            // `error.interrupted` on the next load, so the answer was shown next
            // to a bogus error.
            status: controller.signal.aborted
              ? "interrupted"
              : finalContent
                ? "completed"
                : "error",
            stats: {
              latencyMs: result.latencyMs,
              tokensIn: result.usage.promptTokens ?? estimateMessages(thread),
              tokensOut: result.usage.completionTokens ?? estimateTokens(finalContent),
              finishReason: recordedFinishReason(result),
              ...(typeof result.billing?.charged === "number" ? { creditsCharged: result.billing.charged } : {}),
            },
            error: finalContent ? undefined : { kind: "unknown", message: "error.empty" },
          };
          await db.messages.put(finished);
          void upsertCloudMessage(chat.id, finished, finished.status);
          void autoVersionIfCode(chat.id, assistantId, finished.content, thread);
          if (finalContent) void useAuthStore.getState().refresh();
          // Apply the settled balance/gauge from the server's billing frame.
          if (result.billing && typeof result.billing.balance === "number") {
            useAuthStore.getState().setCredits(result.billing.balance);
          }
          set((state) => ({
            messages: state.messages.map((m) => (m.id === assistantId ? finished : m)),
            streaming: null,
            error: finished.error ? { kind: "unknown", message: "error.empty" } : null,
          }));
        } catch (err) {
          const apiError = err as { kind?: ErrorKind; message?: string; code?: string };
          const partial = get().streaming?.content ?? "";
          if (apiError.code === "credits_exhausted" || partial) {
            void useAuthStore.getState().refresh();
          }
          const errMessage = emitted
            ? "router.midStreamInterrupted"
            : (apiError.message ?? "error.generic");
          const persisted = get().messages.find((m) => m.id === assistantId);
          if (persisted) {
            const failed: Message = {
              ...persisted,
              content: partial,
              status: controller.signal.aborted ? "interrupted" : "error",
              error: { kind: apiError.kind ?? "unknown", message: errMessage },
            };
            await db.messages.put(failed);
            void upsertCloudMessage(chat.id, failed, failed.status);
            set((state) => ({
              messages: state.messages.map((m) => (m.id === assistantId ? failed : m)),
              streaming: null,
              error: { kind: apiError.kind ?? "unknown", message: errMessage },
            }));
            // A connection problem: carry the reply on by itself as soon as the user is back and online.
            if (!controller.signal.aborted && isResumableFailure(apiError.kind, Boolean(partial.trim()))) {
              resumeCoordinator.note(chat.id, assistantId);
            }
          } else {
            set({
              streaming: null,
              error: { kind: apiError.kind ?? "unknown", message: errMessage },
            });
          }
        } finally {
          activeAbort = null;
        }
        return;
      }

      // DEV admin router OR Local BYOK user router: client-side Round-robin + 3-attempt failover
      try {
        const settings = useSettingsStore.getState().settings;
        const activeSkillMode = useUiStore.getState().skillMode;
        const isElementEdit = Boolean(thread[thread.length - 1]?.editContext);
        const intent = await checkBackendPreviewIntent(
          buildIntentMessages(thread, attachmentMap),
          controller.signal,
          activeSkillMode,
          { hasProject: findLatestProjectFilesInThread(thread, thread.length).length > 0 },
        );
        if (intent?.needsPreview && !chat.previewEnabled) {
          void get().setChatPreviewEnabled(chat.id, true);
        }
        const skillId = intent?.skillId;
        const skillSourcesCount =
          (intent?.webSources?.length ?? 0) + (intent?.imageAssets?.length ?? 0);
        if (skillId) {
          set((state) =>
            state.streaming && state.streaming.messageId === assistantId
              ? { streaming: { ...state.streaming, skillId, skillSourcesCount } }
              : state,
          );
        }
        const rawSkillInstruction = (intent?.systemPrompt ?? intent?.builderSystemPrompt ?? "").trim();
        const skillInstruction = isElementEdit
          ? CLIENT_ELEMENT_EDIT_SYSTEM_PROMPT
          : rawSkillInstruction;

        interface ClientRouterMember {
          id: string;
          upstreamId: string;
          displayName: string;
          provider: Provider;
          model: AIModel;
          apiKeys: string[];
          providerName: string;
          billingSource: "site" | "byok";
        }

        let members: ClientRouterMember[] = [];
        if (router.source === "dev" && import.meta.env.DEV) {
          const { devRouterTarget } = await import("@/lib/devAdminMock");
          const devTarget = await devRouterTarget(routerId);
          if (devTarget) {
            members = devTarget.members.map((m) => ({
              id: m.id,
              upstreamId: m.upstreamId,
              displayName: m.displayName,
              provider: m.provider,
              model: {
                id: m.id,
                providerId: m.provider.id,
                modelId: m.upstreamId,
                displayName: m.displayName,
                capabilities: ["text"],
                tier: "free",
                pricingTier: "free",
                enabled: true,
                favorite: false,
                order: 0,
                source: "api",
                createdAt: startedAt,
                updatedAt: startedAt,
              },
              apiKeys: m.apiKeys,
              providerName: m.providerName,
              billingSource: "site",
            }));
          }
        } else {
          const targetProviderIds =
            router.providerIds && router.providerIds.length > 0
              ? router.providerIds
              : router.providerId
                ? [router.providerId]
                : [];
          const attachedProviders = targetProviderIds
            .map((pid) => allProviders.find((p) => p.id === pid && p.enabled))
            .filter((p): p is Provider => Boolean(p));

          const seenMemberModelIds = new Set<string>();
          for (const localProvider of attachedProviders) {
            let storedKey = "";
            if (!localProvider.managed) {
              try {
                storedKey = (await getProviderKey(localProvider.id)) ?? "";
              } catch {
                set({ streaming: null, error: { kind: "auth", message: "error.vaultLocked" } });
                return;
              }
            }
            const candidates = getProviderKeyCandidates(localProvider, storedKey);
            const keys = candidates.length > 0 ? candidates : [storedKey.trim()];
            const eligible = eligibleFreeModelsForLocalProvider(localProvider, allModels);
            for (const m of eligible) {
              if (seenMemberModelIds.has(m.id)) continue;
              seenMemberModelIds.add(m.id);
              members.push({
                id: m.id,
                upstreamId: m.modelId,
                displayName: m.displayName,
                provider: localProvider,
                model: m,
                apiKeys: keys,
                providerName: localProvider.name,
                billingSource: "byok",
              });
            }
          }
        }

        const failover = await executeWithRouterFailover<
          ClientRouterMember,
          Awaited<ReturnType<typeof streamChat>> & { billing?: ServerBilling }
        >({
          routerId,
          members,
          scheduler: clientRouterScheduler,
          maxAttempts: ROUTER_MAX_FAILOVER_ATTEMPTS,
          execute: async (member, { markStreamStarted }) => {
            if (member.provider.auth.header && (!member.apiKeys[0] || !member.apiKeys[0].trim())) {
              return {
                ok: false,
                error: { status: 401, message: "error.noKey" },
              };
            }
            const inputs = await buildApiInputs(thread, attachmentMap, member.provider, member.model);
            const combinedSys = [chat.systemPrompt.trim(), skillInstruction].filter(Boolean).join("\n\n");
            const withSystem: ChatMessageInput[] = combinedSys
              ? [{ role: "system", content: combinedSys }, ...inputs]
              : inputs;

            const keyLimit = Math.min(member.apiKeys.length, MAX_KEY_ATTEMPTS);
            let lastErr: { status?: number; kind?: ErrorKind; message?: string } | null = null;

            for (let k = 0; k < keyLimit; k++) {
              const apiKey = member.apiKeys[k] ?? "";
              if (!emitted) routerSanitizer.reset();
              try {
                const res = await streamChat({
                  provider: member.provider,
                  apiKey,
                  modelId: member.upstreamId,
                  messages: withSystem,
                  params: outputParams,
                  fallbackMaxTokens: chat.params.maxTokens,
                  signal: controller.signal,
                  proxyUrl: settings.proxyUrl || undefined,
                  onDelta: makeDeltaHandler(markStreamStarted),
                });
                if (apiKey) markKeySuccess(apiKey);
                return { ok: true, value: res };
              } catch (err) {
                if (controller.signal.aborted) {
                  return { ok: false, error: { status: 499, message: "aborted" } };
                }
                const apiErr = err as { status?: number; kind?: ErrorKind; message?: string };
                lastErr = apiErr;
                if (apiErr.kind && keyLimit > 1 && apiKey) {
                  markKeyFailure(apiKey, apiErr.kind);
                }
                if (emitted) {
                  return {
                    ok: false,
                    error: {
                      status: apiErr.status ?? 500,
                      message: apiErr.message ?? "router.midStreamInterrupted",
                    },
                  };
                }
                if (!canRotateKey(apiErr.kind) || k >= keyLimit - 1) {
                  break;
                }
              }
            }

            const kind = lastErr?.kind;
            const status =
              lastErr?.status ??
              (kind === "auth"
                ? 401
                : kind === "not-found"
                  ? 404
                  : kind === "rate-limit"
                    ? 429
                    : kind === "timeout"
                      ? 504
                      : kind === "server"
                        ? 502
                        : kind === "network"
                          ? 503
                          : 500);
            return {
              ok: false,
              error: {
                status,
                message: lastErr?.message ?? "error.generic",
                timeout: kind === "timeout",
                network: kind === "network",
              },
            };
          },
        });

        const adminNativeRouter = isAdminPublicRouter(router);
        if (!failover.ok || !failover.value || !failover.usedMember) {
          const partial = get().streaming?.content ?? "";
          const errMsg = failover.midStreamInterrupted
            ? "router.midStreamInterrupted"
            : adminNativeRouter
              ? "error.generic"
              : (failover.error || "error.generic");
          const persisted = get().messages.find((m) => m.id === assistantId);
          if (persisted) {
            const failed: Message = {
              ...persisted,
              ...(adminNativeRouter ? { modelId: router.selectionId, modelDisplayName: router.name } : {}),
              content: partial,
              status: controller.signal.aborted ? "interrupted" : "error",
              error: { kind: "unknown", message: errMsg },
            };
            await db.messages.put(failed);
            void upsertCloudMessage(chat.id, failed, failed.status);
            set((state) => ({
              messages: state.messages.map((m) => (m.id === assistantId ? failed : m)),
              streaming: null,
              error: { kind: "unknown", message: errMsg },
            }));
            // The stream had started and then broke: carry the reply on once the user is back and online.
            if (!controller.signal.aborted && failover.midStreamInterrupted && partial.trim()) {
              resumeCoordinator.note(chat.id, assistantId);
            }
          } else {
            set({ streaming: null, error: { kind: "unknown", message: errMsg } });
          }
          return;
        }

        const result = failover.value;
        const usedMember = failover.usedMember;
        const persisted = get().messages.find((m) => m.id === assistantId);
        const sanitizedContent = routerSanitizer.finalize(result.text);
        const finalReasoning = result.reasoning || get().streaming?.reasoning || "";
        const finalContent =
          sanitizedContent ||
          (!controller.signal.aborted && finalReasoning.trim()
            ? sanitizeScratchpadLeakage(finalReasoning.trim(), { isStreaming: false })
            : "");
        if (finalContent && looksLikeWebProject(finalContent)) {
          void get().setChatPreviewEnabled(chat.id, true);
        }
        const finished: Message = {
          ...(persisted ?? {
            id: assistantId,
            chatId: chat.id,
            role: "assistant",
            parentId: null,
            attachments: [],
            createdAt: startedAt,
          }),
          providerId: "router",
          // Admin public routers never persist or expose the underlying model id
          // on the user-visible message; keep the native router selection + name.
          modelId: adminNativeRouter ? router.selectionId : usedMember.upstreamId,
          modelDisplayName: router.name,
          ...(skillId ? { skillId } : {}),
          ...(skillSourcesCount > 0 ? { skillSourcesCount } : {}),
          content: finalContent,
          reasoning: finalReasoning || undefined,
          status: controller.signal.aborted
            ? "interrupted"
            : finalContent
              ? "completed"
              : "error",
          stats: {
            latencyMs: result.latencyMs,
            tokensIn: result.usage.promptTokens ?? estimateMessages(thread),
            tokensOut: result.usage.completionTokens ?? estimateTokens(finalContent),
            finishReason: recordedFinishReason(result),
            ...(typeof result.billing?.charged === "number" ? { creditsCharged: result.billing.charged } : {}),
          },
          error: finalContent ? undefined : { kind: "unknown", message: "error.empty" },
        };
        await db.messages.put(finished);
        void upsertCloudMessage(chat.id, finished, finished.status);
        void autoVersionIfCode(chat.id, assistantId, finished.content, thread);
        // Router traffic can charge the account server-side (site routers do,
        // BYOK members don't) — re-sync the gauge with the server either way.
        if (finalContent) void useAuthStore.getState().refresh();
        if (finalContent && usedMember.billingSource === "site" && !controller.signal.aborted) {
          // Prefer the authoritative balance the server settled on; the local
          // decrement is only a fallback for servers that predate the frame.
          const reported = result.billing?.source === "site" ? result.billing : undefined;
          if (reported && typeof reported.balance === "number") {
            useAuthStore.getState().setCredits(reported.balance);
          } else {
            useAuthStore.getState().consumeLocalCredit(reported?.charged ?? 1);
          }
          if (import.meta.env.DEV && auth.profile) {
            void import("@/lib/devAdminMock").then(({ recordDevUserMessage }) =>
              recordDevUserMessage({
                userId: auth.profile!.id,
                email: auth.profile!.email,
                displayName: auth.profile!.displayName,
                modelName: usedMember.displayName,
                providerName: usedMember.providerName,
                source: "admin",
                tokens: (finished.stats?.tokensIn ?? 0) + (finished.stats?.tokensOut ?? 0),
              }),
            );
          }
        }
        set((state) => ({
          messages: state.messages.map((m) => (m.id === assistantId ? finished : m)),
          streaming: null,
          error: finished.error ? { kind: "unknown", message: "error.empty" } : null,
        }));
      } finally {
        cancelPendingPartialFlush();
        activeAbort = null;
      }
      return;
    }

    // Local preview: resolve the site model to the real provider + keys stored
    // by the admin panel, then run it through the normal streaming path with
    // full key rotation and live admin usage tracking.
    let forcedKey: string | null = null;
    let forcedKeys: string[] | null = null;
    let devAdminMeta: { modelDisplayName: string; providerName: string } | null = null;
    if (provider.id === SERVER_PROVIDER_ID && import.meta.env.DEV) {
      const { devChatTarget } = await import("@/lib/devAdminMock");
      const dev = await devChatTarget(model.modelId, model.id);
      if (dev) {
        provider = dev.provider;
        forcedKey = dev.apiKey;
        forcedKeys = dev.apiKeys;
        devAdminMeta = { modelDisplayName: dev.modelDisplayName, providerName: dev.providerName };
      }
    }

    if (provider.id === SERVER_PROVIDER_ID) {
      const attachmentMap = new Map(get().attachments.map((a) => [a.id, a]));
      const inputs = await buildApiInputs(thread, attachmentMap, provider, model);
      const codeState = await resolveLatestCodeState(chat.id, thread);
      const baseWithSystem = chat.systemPrompt.trim()
        ? [{ role: "system" as const, content: chat.systemPrompt.trim() }, ...inputs]
        : inputs;
      const withSystem = enrichChatInputsWithCodeState(baseWithSystem, codeState);

      const controller = new AbortController();
      activeAbort = controller;
      const startedAt = Date.now();
      set({
        streaming: {
          chatId: chat.id,
          messageId: assistantId,
          content: seedContent,
          reasoning: seedReasoning,
          startedAt,
          consumesCredits: true,
        },
        error: null,
      });

      const serverSanitizer = createStreamSafetySanitizer(seedContent);
      const appendDelta = (delta: { text?: string; reasoning?: string }) => {
        if (!delta.text && !delta.reasoning) return;
        const sanitizedContent = delta.text ? serverSanitizer.push(delta.text) : undefined;
        set((state) => {
          if (!state.streaming || state.streaming.messageId !== assistantId) return state;
          return {
            streaming: {
              ...state.streaming,
              content: sanitizedContent !== undefined ? sanitizedContent : state.streaming.content,
              reasoning: state.streaming.reasoning + (delta.reasoning ?? ""),
              liveStatus: serverSanitizer.getLiveStatus() ?? state.streaming.liveStatus ?? null,
            },
          };
        });
        schedulePartialFlush(get, assistantId);
      };

      try {
        const activeSkillMode = useUiStore.getState().skillMode;
        const result = await streamServerChat({
          modelId: model.modelId,
          messages: withSystem.map((message) => ({ role: message.role, content: message.content })),
          params: outputParams,
          skillMode: activeSkillMode,
          continueInFence: endsInsideCodeFence(seedContent),
          signal: controller.signal,
          onDelta: appendDelta,
          onPreviewIntent: (enabled) => {
            if (enabled) void get().setChatPreviewEnabled(chat.id, true);
          },
          onSkillResolved: (skillId, sourcesCount) => {
            set((state) =>
              state.streaming && state.streaming.messageId === assistantId
                ? {
                    streaming: {
                      ...state.streaming,
                      skillId,
                      skillSourcesCount: sourcesCount,
                    },
                  }
                : state,
            );
          },
        });
        const persisted = get().messages.find((m) => m.id === assistantId);
        const sanitizedContent = serverSanitizer.finalize(result.text);
        const finalReasoning = result.reasoning || get().streaming?.reasoning || "";
        const wasAbortedEarly = controller.signal.aborted || result.finishReason === "aborted";
        const finalContent =
          sanitizedContent ||
          (!wasAbortedEarly && finalReasoning.trim()
            ? sanitizeScratchpadLeakage(finalReasoning.trim(), { isStreaming: false })
            : "");
        if (result.previewIntent || (finalContent && looksLikeWebProject(finalContent))) {
          void get().setChatPreviewEnabled(chat.id, true);
        }
        const wasAborted = controller.signal.aborted || result.finishReason === "aborted";
        const finished: Message = {
          ...(persisted ?? {
            id: assistantId,
            chatId: chat.id,
            role: "assistant",
            parentId: null,
            attachments: [],
            createdAt: startedAt,
          }),
          providerId: provider.id,
          modelId: model.modelId,
          ...(result.skillId ? { skillId: result.skillId } : {}),
          ...(result.skillSourcesCount ? { skillSourcesCount: result.skillSourcesCount } : {}),
          content: finalContent,
          reasoning: finalReasoning || undefined,
          status: wasAborted ? "interrupted" : finalContent ? "completed" : "error",
          ...(wasAborted
            ? { error: { kind: "unknown" as ErrorKind, message: "error.interrupted" } }
            : {
                stats: {
                  latencyMs: result.latencyMs,
                  tokensIn: result.usage.promptTokens ?? estimateMessages(thread),
                  tokensOut: result.usage.completionTokens ?? estimateTokens(finalContent),
                  finishReason: recordedFinishReason(result),
                },
                error: finalContent ? undefined : { kind: "unknown" as ErrorKind, message: "error.empty" },
              }),
        };
        await db.messages.put(finished);
        void upsertCloudMessage(chat.id, finished, finished.status);
        if (!wasAborted && finalContent) {
          void autoVersionIfCode(chat.id, assistantId, finished.content, thread);
          void useAuthStore.getState().refresh();
        } else if (wasAborted) {
          window.setTimeout(() => void useAuthStore.getState().refresh(), 300);
        }
        set((state) => ({
          messages: state.messages.map((m) => (m.id === assistantId ? finished : m)),
          streaming: null,
          statusMessage: "",
          error: !wasAborted && finished.error ? { kind: "unknown", message: "error.empty" } : null,
        }));
      } catch (err) {
        const apiError = err as { kind?: ErrorKind; message?: string; code?: string };
        const partial = get().streaming?.content ?? "";
        if (apiError.code === "credits_exhausted") {
          void useAuthStore.getState().refresh();
        } else if (partial) {
          window.setTimeout(() => void useAuthStore.getState().refresh(), 300);
        }
        // An interruption is a stream that was cut while it was still producing
        // text (Stop button, dropped network, refresh). A finished stream that
        // simply produced nothing must say so instead of blaming the connection.
        const aborted = controller.signal.aborted || apiError.message === "aborted";
        const isMidStream = Boolean(partial.trim()) && aborted;
        const errMessage = isMidStream
          ? "error.interrupted"
          : apiError.message && apiError.message !== "aborted"
            ? apiError.message
            : partial.trim()
              ? "error.interrupted"
              : "error.empty";
        const persisted = get().messages.find((m) => m.id === assistantId);
        if (persisted) {
          const failed: Message = {
            ...persisted,
            content: partial,
            status: isMidStream ? "interrupted" : "error",
            error: { kind: apiError.kind ?? "unknown", message: errMessage },
          };
          await db.messages.put(failed);
          void upsertCloudMessage(chat.id, failed, failed.status);
          set((state) => ({
            messages: state.messages.map((m) => (m.id === assistantId ? failed : m)),
            streaming: null,
            statusMessage: "",
            error: isMidStream ? null : { kind: apiError.kind ?? "unknown", message: errMessage },
          }));
          // A connection problem: carry the reply on by itself as soon as the user is back and online.
          if (!aborted && isResumableFailure(apiError.kind, Boolean(partial.trim()))) {
            resumeCoordinator.note(chat.id, assistantId);
          }
        } else {
          set({
            streaming: null,
            statusMessage: "",
            error: { kind: apiError.kind ?? "unknown", message: errMessage },
          });
        }
      } finally {
        cancelPendingPartialFlush();
        activeAbort = null;
      }
      return;
    }

    // The selected model may exist on several gateways. Keep the user's route
    // first, then queue every equivalent model so quota failures switch hosts
    // without changing the model they picked.
    const allProviders = useProvidersStore.getState().providers;
    const allModels = useProvidersStore.getState().models;
    // When devChatTarget resolved a server-preview model, stay strictly on that
    // dev-admin provider instead of mixing its key with BYOK routes.
    const routes = forcedKey
      ? [{ provider, model }]
      : orderRoutes(buildModelRoutes(model, allProviders, allModels));
    if (routes.length === 0) routes.push({ provider, model });

    const attachmentMap = new Map(get().attachments.map((a) => [a.id, a]));
    const settings = useSettingsStore.getState().settings;

    const controller = new AbortController();
    activeAbort = controller;
    const startedAt = Date.now();
    let emitted = false;
    set({
      streaming: {
        chatId: chat.id,
        messageId: assistantId,
        content: seedContent,
        reasoning: seedReasoning,
        startedAt,
        consumesCredits: Boolean(devAdminMeta),
      },
      error: null,
    });

    const byokSanitizer = createStreamSafetySanitizer(seedContent);
    const appendDelta = (delta: { text?: string; reasoning?: string }) => {
      if (delta.text || delta.reasoning) emitted = true;
      const sanitizedContent = delta.text ? byokSanitizer.push(delta.text) : undefined;
      set((state) => {
        if (!state.streaming || state.streaming.messageId !== assistantId) return state;
        return {
          streaming: {
            ...state.streaming,
            content: sanitizedContent !== undefined ? sanitizedContent : state.streaming.content,
            reasoning: state.streaming.reasoning + (delta.reasoning ?? ""),
            liveStatus: byokSanitizer.getLiveStatus() ?? state.streaming.liveStatus ?? null,
          },
        };
      });
      schedulePartialFlush(get, assistantId);
    };

    try {
      // Evaluate the 4-skill router + live web/photo search via the backend BEFORE
      // starting BYOK streaming so: (1) build chats unlock the preview slider on
      // frame 0, and (2) real BYOK models receive the full tailored skill prompt.
      const activeSkillMode = useUiStore.getState().skillMode;
      const isElementEdit = Boolean(thread[thread.length - 1]?.editContext);
      const byokIntent = await checkBackendPreviewIntent(
        buildIntentMessages(thread, attachmentMap),
        controller.signal,
        activeSkillMode,
        { hasProject: findLatestProjectFilesInThread(thread, thread.length).length > 0 },
      );
      if (byokIntent?.needsPreview && !chat.previewEnabled) {
        void get().setChatPreviewEnabled(chat.id, true);
      }
      const byokSkillId = byokIntent?.skillId;
      const byokSourcesCount =
        (byokIntent?.webSources?.length ?? 0) + (byokIntent?.imageAssets?.length ?? 0);
      if (byokSkillId) {
        set((state) =>
          state.streaming && state.streaming.messageId === assistantId
            ? {
                streaming: {
                  ...state.streaming,
                  skillId: byokSkillId,
                  skillSourcesCount: byokSourcesCount,
                },
              }
            : state,
        );
      }
      const rawByokInstruction = (byokIntent?.systemPrompt ?? byokIntent?.builderSystemPrompt ?? "").trim();
      const skillInstruction = isElementEdit
        ? CLIENT_ELEMENT_EDIT_SYSTEM_PROMPT
        : rawByokInstruction;

      let result: Awaited<ReturnType<typeof streamChat>> | null = null;
      let lastError: unknown = null;
      let usedRoute = routes[0]!;
      let attempts = 0;
      const latestByokCodeState = await resolveLatestCodeState(chat.id, thread);
      const withSystemFor = (inputs: ChatMessageInput[]): ChatMessageInput[] => {
        const combined = [chat.systemPrompt.trim(), skillInstruction].filter(Boolean).join("\n\n");
        const base = combined ? [{ role: "system" as const, content: combined }, ...inputs] : inputs;
        return enrichChatInputsWithCodeState(base, latestByokCodeState);
      };

      for (let r = 0; r < routes.length && attempts < MAX_ROUTE_ATTEMPTS; r += 1) {
        const route = routes[r]!;
        const routeProvider = route.provider;
        const routeModel = route.model;

        let storedKey = "";
        if (!routeProvider.managed) {
          if (forcedKey) {
            storedKey = forcedKey;
          } else {
            try {
              storedKey = (await getProviderKey(routeProvider.id)) ?? "";
            } catch {
              set({ error: { kind: "auth", message: "error.vaultLocked" } });
              return;
            }
          }
        }
        const trimmedStored = storedKey.trim();
        const keyCandidates = forcedKeys && forcedKeys.length > 0
          ? forcedKeys
          : getProviderKeyCandidates(routeProvider, storedKey);
        // Never falsely report "no stored key" when the user DOES have a stored
        // key that was only cooling down from an earlier error on another model
        // (e.g. a 402 on a paid model or 429/404 on one free model). Only skip
        // a cooling key when another alternate route is available to try next.
        const hasAlternateRoute = r < routes.length - 1;
        const keys =
          keyCandidates.length > 0
            ? keyCandidates
            : !routeProvider.managed && trimmedStored && !hasAlternateRoute
              ? [trimmedStored]
              : [""];
        if (routeProvider.auth.header && keys[0] === "") {
          lastError = {
            kind: "auth",
            message: trimmedStored ? "error.generic" : "error.noKey",
          };
          continue;
        }

        const inputs = await buildApiInputs(thread, attachmentMap, routeProvider, routeModel);
        const withSystem = withSystemFor(inputs);
        const keyAttempts = Math.min(keys.length, MAX_KEY_ATTEMPTS);

        for (let k = 0; k < keyAttempts && attempts < MAX_ROUTE_ATTEMPTS; k += 1) {
          attempts += 1;
          const apiKey = keys[k]!;
          if (!emitted) byokSanitizer.reset();
          try {
            result = await streamChat({
              provider: routeProvider,
              apiKey,
              modelId: routeModel.modelId,
              messages: withSystem,
              params: outputParams,
              fallbackMaxTokens: chat.params.maxTokens,
              signal: controller.signal,
              proxyUrl: settings.proxyUrl || undefined,
              onDelta: appendDelta,
            });
            markKeySuccess(apiKey);
            markRouteSuccess(route);
            usedRoute = route;
            break;
          } catch (err) {
            lastError = err;
            const kind = (err as { kind?: ErrorKind }).kind;
            if (kind) {
              // Only put a key into cooldown when rotating across multiple keys;
              // cooling a user's single BYOK key would lock out all other free
              // models on that provider for 10–30 minutes after one model fails.
              if (keyAttempts > 1) markKeyFailure(apiKey, kind);
              if (routes.length > 1) markRouteFailure(route, kind);
            }
            // Never replay once tokens reached the UI: that would duplicate the
            // answer. Switching routes is silent only before the first delta.
            if (emitted || controller.signal.aborted) throw err;
            const canTryKey = canRotateKey(kind) && k < keyAttempts - 1 && attempts < MAX_ROUTE_ATTEMPTS;
            const canTryRoute = canRotateRoute(kind) && r < routes.length - 1 && attempts < MAX_ROUTE_ATTEMPTS;
            if (!canTryKey && !canTryRoute) throw err;
          }
        }
        if (result) break;
      }

      if (!result) throw lastError ?? new Error("error.generic");
      const persisted = get().messages.find((m) => m.id === assistantId);
      const sanitizedContent = byokSanitizer.finalize(result.text);
      const finalReasoning = result.reasoning || get().streaming?.reasoning || "";
      const finalContent =
        sanitizedContent ||
        (!controller.signal.aborted && finalReasoning.trim()
          ? sanitizeScratchpadLeakage(finalReasoning.trim(), { isStreaming: false })
          : "");
      if (finalContent && looksLikeWebProject(finalContent)) {
        void get().setChatPreviewEnabled(chat.id, true);
      }
      const finished: Message = {
        ...(persisted ?? {
          id: assistantId,
          chatId: chat.id,
          role: "assistant",
          parentId: null,
          attachments: [],
          createdAt: startedAt,
        }),
        providerId: usedRoute.provider.id,
        modelId: usedRoute.model.modelId,
        ...(byokSkillId ? { skillId: byokSkillId } : {}),
        ...(byokSourcesCount > 0 ? { skillSourcesCount: byokSourcesCount } : {}),
        content: finalContent,
        reasoning: finalReasoning || undefined,
        stats: {
          latencyMs: result.latencyMs,
          tokensIn: result.usage.promptTokens ?? estimateMessages(thread),
          tokensOut: result.usage.completionTokens ?? estimateTokens(finalContent),
          finishReason: recordedFinishReason(result),
        },
        status: controller.signal.aborted
          ? "interrupted"
          : finalContent
            ? "completed"
            : "error",
        error: finalContent ? undefined : { kind: "unknown", message: "error.empty" },
      };
      await db.messages.put(finished);
      // Mirror the finished reply to PostgreSQL. Replies generated in the browser
      // with the user's own key never touch the server, and this path used to
      // skip the cloud write entirely: the row created when streaming started
      // stayed `status:"streaming"` with 0 characters forever. On the next load
      // `hydrateUserData` mapped that blank row over the finished local reply
      // (empty content, then flagged `error.interrupted` + `error.empty`), so a
      // reply the user had just read vanished and every follow-up failed the same
      // way. One small row per reply is the price of reload surviving.
      void upsertCloudMessage(chat.id, finished, finished.status);
      void autoVersionIfCode(chat.id, assistantId, finished.content, thread);
      // Re-sync the credit gauge with the server. User-added providers never
      // drain credits server-side, so this heals any stale local drift.
      if (finalContent && !devAdminMeta) void useAuthStore.getState().refresh();
      // Only the DEV admin-panel (site) provider emulates the server-side
      // credit drain here. User-added providers NEVER consume credits.
      if (finalContent && !controller.signal.aborted && devAdminMeta) {
        useAuthStore.getState().consumeLocalCredit(1);
        if (import.meta.env.DEV && auth.profile && devAdminMeta) {
          void import("@/lib/devAdminMock").then(({ recordDevUserMessage }) =>
            recordDevUserMessage({
              userId: auth.profile!.id,
              email: auth.profile!.email,
              displayName: auth.profile!.displayName,
              modelName: devAdminMeta!.modelDisplayName,
              providerName: devAdminMeta!.providerName,
              source: "admin",
              tokens: (finished.stats?.tokensIn ?? 0) + (finished.stats?.tokensOut ?? 0),
            }),
          );
        }
      }
      set((state) => ({
        messages: state.messages.map((m) => (m.id === assistantId ? finished : m)),
        streaming: null,
        error: finished.error ? { kind: "unknown", message: "error.empty" } : null,
      }));
    } catch (err) {
      const apiError = err as { kind?: ErrorKind; message?: string };
      const partial = get().streaming?.content ?? "";
      const persisted = get().messages.find((m) => m.id === assistantId);
      if (persisted) {
        const abortedHere = controller.signal.aborted || apiError.message === "aborted";
        const failed: Message = {
          ...persisted,
          content: partial,
          status: abortedHere ? "interrupted" : "error",
          error: { kind: apiError.kind ?? "unknown", message: apiError.message ?? "error.generic" },
        };
        await db.messages.put(failed);
        // Same reason as the success path: a failed BYOK attempt must leave a
        // finalised cloud row, never a `streaming` placeholder that a reload turns
        // into a blank `error.interrupted` bubble.
        void upsertCloudMessage(chat.id, failed, failed.status);
        set((state) => ({
          messages: state.messages.map((m) => (m.id === assistantId ? failed : m)),
          streaming: null,
          error: { kind: apiError.kind ?? "unknown", message: apiError.message ?? "error.generic" },
        }));
        // A connection problem: carry the reply on by itself as soon as the user is back and online.
        if (!abortedHere && isResumableFailure(apiError.kind, Boolean(partial.trim()))) {
          resumeCoordinator.note(chat.id, assistantId);
        }
      } else {
        set({ streaming: null, error: { kind: apiError.kind ?? "unknown", message: apiError.message ?? "error.generic" } });
      }
    } finally {
      cancelPendingPartialFlush();
      activeAbort = null;
    }
  },
}));

/* ------------------------------------------------------------------ */
/* Accidental-refresh guard + last-chance flush                         */
/* ------------------------------------------------------------------ */

// Register/unregister the beforeunload prompt with the streaming lifecycle.
useChatsStore.subscribe((state, previous) => {
  const streaming = Boolean(state.streaming);
  if (streaming === Boolean(previous.streaming)) return;
  syncBeforeUnloadGuard(streaming);
});

// Best effort: persist the latest partial reply the moment the tab hides or
// starts unloading. Dexie usually lands within the browser's grace window.
function flushOnLeave(): void {
  const state = useChatsStore.getState();
  const streaming = state.streaming;
  if (!streaming) return;
  // 1. Local: persist the newest partial text so a reload shows it immediately.
  void flushPartialToDexie(useChatsStore.getState, streaming.messageId);
  // 2. Cloud: mark the row `interrupted` server-side with the same partial text.
  //    Without this the server row kept `status="streaming"` and no content, so
  //    a reload (or another device) hydrated an empty bubble and the reply that
  //    had already been generated was lost. `sendBeacon`/keepalive keeps the
  //    request alive after the page is gone.
  const partial = state.messages.find((m) => m.id === streaming.messageId);
  try {
    sendCloudInterruptBeacon(streaming.chatId, {
      messageId: streaming.messageId,
      content: streaming.content || partial?.content,
      accessToken: activeStreamAccessToken,
    });
  } catch {
    // Unload-time transport failures are best effort.
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushOnLeave);
}
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushOnLeave();
  });
}
