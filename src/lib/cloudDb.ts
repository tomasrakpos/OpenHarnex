/**
 * Cloud Repository (PostgreSQL / Supabase Single Source of Truth).
 *
 * Bridges the frontend Zustand stores and temporary Dexie IndexedDB cache to
 * the `/api/conversations` PostgreSQL tables (`conversations`, `messages`,
 * `project_artifacts`) with full multi-device sync, versioned code artifacts,
 * `beforeunload` keepalive stream-interrupt beacons, and `ilike` search.
 */

import { apiFetch } from "@/lib/api";
import { DEFAULT_SETTINGS } from "@/db";
import { currentAccessToken, supabaseConfigured } from "@/lib/supabase";
import type {
  Chat,
  Message,
  MessageStatus,
  ProjectArtifact,
  ProjectVersion,
  SkillMode,
  VirtualFile,
} from "@/lib/types";

export interface CloudConversationDto {
  id: string;
  user_id: string;
  title: string;
  mode: string;
  model_id: string | null;
  provider_id?: string | null;
  pinned: boolean;
  archived: boolean;
  created_at: string;
  updated_at: string;
}

export interface CloudMessageDto {
  id: string;
  conversation_id: string;
  parent_id?: string | null;
  role: "user" | "assistant" | "system";
  content: string;
  reasoning?: string | null;
  files: unknown[];
  status: MessageStatus;
  tokens_used: number;
  model_id?: string | null;
  created_at: string;
}

export interface CloudArtifactDto {
  id: string;
  conversation_id: string;
  message_id: string | null;
  version: number;
  file_path: string;
  code_content: string;
  files?: VirtualFile[];
  preview_type: "react" | "html" | "game";
  is_current: boolean;
  created_at: string;
}

export interface CloudSearchHit {
  chat: Chat;
  message: Message | null;
  matchedIn: "title" | "message" | "both";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(id: string | null | undefined): id is string {
  return typeof id === "string" && UUID_RE.test(id);
}

/**
 * Maps a PostgreSQL `conversations` row into the UI `Chat` model.
 */
export function cloudDtoToChat(row: CloudConversationDto, existing?: Chat): Chat {
  const createdAt = Date.parse(row.created_at) || existing?.createdAt || Date.now();
  const updatedAt = Date.parse(row.updated_at) || existing?.updatedAt || createdAt;
  return {
    id: row.id,
    title: row.title || existing?.title || "گفتگوی جدید",
    systemPrompt: existing?.systemPrompt ?? "",
    pinned: Boolean(row.pinned),
    previewEnabled:
      existing?.previewEnabled ?? (row.mode === "website" || row.mode === "game" ? true : undefined),
    folderId: existing?.folderId,
    providerId: row.provider_id ?? existing?.providerId,
    modelId: row.model_id ?? existing?.modelId,
    params: existing?.params ?? {
      temperature: DEFAULT_SETTINGS.temperature,
      topP: DEFAULT_SETTINGS.topP,
      maxTokens: DEFAULT_SETTINGS.maxTokens,
    },
    currentLeafId: existing?.currentLeafId ?? null,
    createdAt,
    updatedAt,
  };
}

/**
 * Maps a PostgreSQL `messages` row into the UI `Message` model.
 */
export function cloudDtoToMessage(row: CloudMessageDto, existing?: Message): Message {
  const createdAt = Date.parse(row.created_at) || existing?.createdAt || Date.now();
  // A local reply that already finished must survive a hydration pass. The cloud
  // row is written once, when the assistant bubble is created, and — for replies
  // produced in the browser with the user's own API key — never updated
  // afterwards, so it stays `streaming` with "" while the local copy holds the
  // finished answer. Adopting that empty row deleted a reply the user had just
  // read, wrote the blank back to Dexie, and made the caller flag it as
  // `error.interrupted`. An empty cloud body never overwrites a finished local
  // reply; a cloud row with real content still wins.
  const remoteStatus = row.status ?? existing?.status ?? "completed";
  const remoteContent = row.content ?? "";
  const localIsFinal =
    Boolean(existing) &&
    (existing!.status === "completed" || existing!.status === "interrupted" || existing!.status === "error");
  // Never let an empty cloud row overwrite a finished local reply.
  const keepLocal = localIsFinal && remoteContent.trim() === "" && (existing!.content ?? "").trim() !== "";
  const status: MessageStatus = keepLocal ? (existing!.status ?? "completed") : remoteStatus;
  const error =
    status === "interrupted"
      ? { kind: "unknown" as const, message: "error.interrupted" }
      : status === "error"
        ? existing?.error ?? { kind: "server" as const, message: "error.serverBusy" }
        : existing?.error;

  return {
    id: row.id,
    chatId: row.conversation_id,
    role: row.role,
    content: keepLocal ? existing!.content : remoteContent,
    reasoning: row.reasoning ?? existing?.reasoning,
    parentId: row.parent_id ?? existing?.parentId ?? null,
    attachments: existing?.attachments ?? [],
    status,
    editContext: existing?.editContext,
    providerId: existing?.providerId,
    modelId: row.model_id ?? existing?.modelId,
    modelDisplayName: existing?.modelDisplayName,
    skillId: existing?.skillId,
    skillSourcesCount: existing?.skillSourcesCount,
    error,
    stats:
      row.tokens_used > 0
        ? { ...(existing?.stats ?? {}), tokensOut: row.tokens_used }
        : existing?.stats,
    createdAt,
    updatedAt: existing?.updatedAt ?? createdAt,
  };
}

/**
 * Maps a PostgreSQL `project_artifacts` row into both `ProjectArtifact` and `ProjectVersion`.
 */
export function cloudDtoToArtifact(row: CloudArtifactDto): ProjectArtifact {
  const createdAt = Date.parse(row.created_at) || Date.now();
  const fallbackLanguage = row.file_path.endsWith(".html")
    ? "html"
    : row.file_path.endsWith(".css")
      ? "css"
      : "tsx";
  const files: VirtualFile[] =
    Array.isArray(row.files) && row.files.length > 0
      ? row.files
      : [
          {
            path: row.file_path || "App.tsx",
            language: fallbackLanguage,
            content: row.code_content,
          },
        ];

  return {
    id: row.id,
    conversationId: row.conversation_id,
    messageId: row.message_id,
    version: row.version,
    filePath: row.file_path || "App.tsx",
    codeContent: row.code_content,
    files,
    previewType: row.preview_type || "react",
    isCurrent: Boolean(row.is_current),
    createdAt,
  };
}

export function artifactToProjectVersion(artifact: ProjectArtifact): ProjectVersion {
  return {
    id: artifact.id,
    chatId: artifact.conversationId,
    messageId: artifact.messageId ?? "",
    label: `v${artifact.version} · ${artifact.filePath}`,
    files: artifact.files,
    version: artifact.version,
    filePath: artifact.filePath,
    codeContent: artifact.codeContent,
    previewType: artifact.previewType,
    isCurrent: artifact.isCurrent,
    createdAt: artifact.createdAt,
  };
}

/**
 * Returns true when Supabase cloud env is configured AND an access token exists.
 */
export async function isCloudDbActive(): Promise<boolean> {
  if (!supabaseConfigured()) return false;
  const token = await currentAccessToken().catch(() => null);
  return Boolean(token);
}

export async function fetchCloudConversations(limit = 80): Promise<CloudConversationDto[]> {
  if (!(await isCloudDbActive())) return [];
  const data = await apiFetch<{ conversations?: CloudConversationDto[] }>(
    `/api/conversations?limit=${limit}`,
  );
  return data?.conversations ?? [];
}

export async function fetchCloudConversationDetail(conversationId: string): Promise<{
  conversation: CloudConversationDto | null;
  messages: CloudMessageDto[];
  artifacts: CloudArtifactDto[];
} | null> {
  if (!isValidUuid(conversationId) || !(await isCloudDbActive())) return null;
  try {
    const data = await apiFetch<{
      conversation: CloudConversationDto;
      messages: CloudMessageDto[];
      artifacts: CloudArtifactDto[];
    }>(`/api/conversations/${encodeURIComponent(conversationId)}`);
    return {
      conversation: data?.conversation ?? null,
      messages: data?.messages ?? [],
      artifacts: data?.artifacts ?? [],
    };
  } catch {
    return null;
  }
}

export async function upsertCloudConversation(
  chat: Chat,
  mode: SkillMode | "thinking" = "auto",
): Promise<CloudConversationDto | null> {
  if (!isValidUuid(chat.id) || !(await isCloudDbActive())) return null;
  try {
    const data = await apiFetch<{ conversation: CloudConversationDto }>("/api/conversations", {
      method: "POST",
      body: {
        id: chat.id,
        title: chat.title,
        mode,
        modelId: chat.modelId ?? null,
        providerId: chat.providerId ?? null,
        pinned: chat.pinned,
      },
    });
    return data?.conversation ?? null;
  } catch {
    return null;
  }
}

export async function patchCloudConversation(
  conversationId: string,
  patch: Partial<{
    title: string;
    mode: SkillMode | "thinking";
    modelId: string | null;
    providerId: string | null;
    pinned: boolean;
    archived: boolean;
  }>,
): Promise<CloudConversationDto | null> {
  if (!isValidUuid(conversationId) || !(await isCloudDbActive())) return null;
  try {
    const data = await apiFetch<{ conversation: CloudConversationDto }>(
      `/api/conversations/${encodeURIComponent(conversationId)}`,
      { method: "PATCH", body: patch },
    );
    return data?.conversation ?? null;
  } catch {
    return null;
  }
}

export async function deleteCloudConversation(conversationId: string): Promise<boolean> {
  if (!isValidUuid(conversationId) || !(await isCloudDbActive())) return false;
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}`, {
      method: "DELETE",
    });
    return true;
  } catch {
    return false;
  }
}

export async function upsertCloudMessage(
  conversationId: string,
  message: Message,
  explicitStatus?: MessageStatus,
): Promise<CloudMessageDto | null> {
  if (!isValidUuid(conversationId) || !isValidUuid(message.id) || !(await isCloudDbActive())) {
    return null;
  }
  const status: MessageStatus =
    explicitStatus ??
    message.status ??
    (message.error?.message === "error.interrupted"
      ? "interrupted"
      : message.error
        ? "error"
        : "completed");

  try {
    const data = await apiFetch<{ message: CloudMessageDto }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
      {
        method: "POST",
        body: {
          id: message.id,
          parentId: message.parentId,
          role: message.role,
          content: message.content,
          reasoning: message.reasoning ?? null,
          files: [],
          status,
          tokensUsed: (message.stats?.tokensIn ?? 0) + (message.stats?.tokensOut ?? 0),
          modelId: message.modelId ?? null,
        },
      },
    );
    return data?.message ?? null;
  } catch {
    return null;
  }
}

export async function patchCloudMessage(
  conversationId: string,
  messageId: string,
  patch: Partial<{
    content: string;
    reasoning: string | null;
    status: MessageStatus;
    tokensUsed: number;
  }>,
): Promise<CloudMessageDto | null> {
  if (!isValidUuid(conversationId) || !isValidUuid(messageId) || !(await isCloudDbActive())) {
    return null;
  }
  try {
    const data = await apiFetch<{ message: CloudMessageDto }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`,
      { method: "PATCH", body: patch },
    );
    return data?.message ?? null;
  } catch {
    return null;
  }
}

/**
 * Phase 9: Emergency keepalive/beacon called on `beforeunload` / `pagehide` while
 * an assistant response is still streaming. Marks the message `interrupted` in
 * PostgreSQL and flushes the partial text accumulated so far.
 */
export function sendCloudInterruptBeacon(
  conversationId: string,
  payload: { messageId?: string; content?: string; accessToken?: string | null },
): void {
  if (!isValidUuid(conversationId) || !supabaseConfigured()) return;
  const token = payload.accessToken ?? null;
  if (!token) return;

  const endpoint = `/api/conversations/${encodeURIComponent(conversationId)}/interrupt?access_token=${encodeURIComponent(token)}`;
  const bodyJson = JSON.stringify({
    messageId: payload.messageId,
    content: payload.content,
  });

  try {
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const blob = new Blob([bodyJson], { type: "application/json" });
      const queued = navigator.sendBeacon(endpoint, blob);
      if (queued) return;
    }
  } catch {
    // Fall through to fetch keepalive.
  }

  try {
    void fetch(`/api/conversations/${encodeURIComponent(conversationId)}/interrupt`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: bodyJson,
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Ignore unload transport failures.
  }
}

export async function getLatestCloudArtifact(
  conversationId: string,
): Promise<ProjectArtifact | null> {
  if (!isValidUuid(conversationId) || !(await isCloudDbActive())) return null;
  try {
    const data = await apiFetch<{ latest: CloudArtifactDto | null }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/artifacts?current=1`,
    );
    return data?.latest ? cloudDtoToArtifact(data.latest) : null;
  } catch {
    return null;
  }
}

export async function listCloudArtifacts(conversationId: string): Promise<ProjectArtifact[]> {
  if (!isValidUuid(conversationId) || !(await isCloudDbActive())) return [];
  try {
    const data = await apiFetch<{ artifacts: CloudArtifactDto[] }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/artifacts`,
    );
    return (data?.artifacts ?? []).map(cloudDtoToArtifact);
  } catch {
    return [];
  }
}

export async function saveCloudArtifact(
  conversationId: string,
  input: {
    messageId?: string | null;
    filePath: string;
    codeContent: string;
    files?: VirtualFile[];
    previewType?: "react" | "html" | "game";
  },
): Promise<ProjectArtifact | null> {
  if (!isValidUuid(conversationId) || !input.codeContent.trim() || !(await isCloudDbActive())) {
    return null;
  }
  try {
    const data = await apiFetch<{ artifact: CloudArtifactDto | null }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/artifacts`,
      {
        method: "POST",
        body: {
          messageId: input.messageId ?? null,
          filePath: input.filePath,
          codeContent: input.codeContent,
          files: input.files ?? [],
          previewType: input.previewType ?? "react",
        },
      },
    );
    return data?.artifact ? cloudDtoToArtifact(data.artifact) : null;
  } catch {
    return null;
  }
}

export async function activateCloudArtifactVersion(
  conversationId: string,
  artifactId: string,
): Promise<ProjectArtifact | null> {
  if (!isValidUuid(conversationId) || !isValidUuid(artifactId) || !(await isCloudDbActive())) {
    return null;
  }
  try {
    const data = await apiFetch<{ artifact: CloudArtifactDto | null }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/artifacts/${encodeURIComponent(artifactId)}/activate`,
      { method: "POST" },
    );
    return data?.artifact ? cloudDtoToArtifact(data.artifact) : null;
  } catch {
    return null;
  }
}

/**
 * Phase 11.4: Honest PostgreSQL `ilike` search over conversation titles + message contents.
 * Returns `null` when cloud DB is offline/inactive so the caller can run exact local `ilike` fallback.
 */
export async function searchCloudConversationsIlike(
  query: string,
  limit = 40,
): Promise<CloudSearchHit[] | null> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  if (!(await isCloudDbActive())) return null;
  try {
    const data = await apiFetch<{
      conversations: CloudConversationDto[];
      hits: Array<{
        conversation: CloudConversationDto;
        message: CloudMessageDto | null;
        matchedIn: "title" | "message" | "both";
      }>;
    }>(`/api/conversations?q=${encodeURIComponent(trimmed)}&limit=${limit}`);
    return (data?.hits ?? []).map((h) => ({
      chat: cloudDtoToChat(h.conversation),
      message: h.message ? cloudDtoToMessage(h.message) : null,
      matchedIn: h.matchedIn,
    }));
  } catch {
    return null;
  }
}
