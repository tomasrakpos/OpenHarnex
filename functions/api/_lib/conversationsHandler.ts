/**
 * Cloud Conversations, Messages, Versioned Project Artifacts & PostgreSQL `ilike` Search API.
 *
 * Supabase/PostgreSQL is the Single Source of Truth for authenticated users:
 *   GET    /api/conversations                          List conversations (or `?q=...` PostgreSQL ilike search)
 *   POST   /api/conversations                          Create / upsert conversation
 *   GET    /api/conversations/:id                      Fetch conversation + messages + artifacts
 *   PATCH  /api/conversations/:id                      Update title, mode, model, pinned, archived
 *   DELETE /api/conversations/:id                      Delete conversation (cascades messages & artifacts)
 *   POST   /api/conversations/:id/messages             Insert / upsert message
 *   PATCH  /api/conversations/:id/messages/:messageId  Update message content / status / tokens
 *   POST   /api/conversations/:id/interrupt            Mark streaming message(s) as `interrupted` (keepalive/beacon)
 *   GET    /api/conversations/:id/artifacts            List versioned project artifacts (`?current=1` for latest)
 *   POST   /api/conversations/:id/artifacts            Append next version (`version = prev + 1`, `is_current = true`)
 *   POST   /api/conversations/:id/artifacts/:aid/activate  Rollback `is_current` to an earlier version
 */

import { resolveAuth, type AuthEnv } from "./auth";
import type { HandlerContext } from "./background";
import { eq, sbFetch, sbJson, supabaseConfigured, type SupabaseEnv } from "./supabase";
import { apiHeaders, clientIp, jsonError, readJsonBody, rejectedOrigin } from "../security";
import { enforceRateLimit } from "./rateLimit";

export type ConversationsEnv = AuthEnv & SupabaseEnv;

export type ConversationMode = "auto" | "website" | "game" | "chat" | "thinking" | "deep_thinking";
export type CloudMessageStatus = "streaming" | "completed" | "error" | "interrupted";
export type ArtifactPreviewType = "react" | "html" | "game";

export interface CloudConversationRow {
  id: string;
  user_id: string;
  title: string;
  mode: ConversationMode;
  model_id: string | null;
  provider_id?: string | null;
  pinned: boolean;
  archived: boolean;
  created_at: string;
  updated_at: string;
}

export interface CloudMessageRow {
  id: string;
  conversation_id: string;
  parent_id?: string | null;
  role: "user" | "assistant" | "system";
  content: string;
  reasoning?: string | null;
  files: unknown[];
  status: CloudMessageStatus;
  tokens_used: number;
  model_id?: string | null;
  created_at: string;
}

export interface CloudProjectArtifactRow {
  id: string;
  conversation_id: string;
  message_id: string | null;
  version: number;
  file_path: string;
  code_content: string;
  files?: unknown[];
  preview_type: ArtifactPreviewType;
  is_current: boolean;
  created_at: string;
}

export interface CloudSearchHitDto {
  conversation: CloudConversationRow;
  message: CloudMessageRow | null;
  matchedIn: "title" | "message" | "both";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_MODES = new Set<ConversationMode>([
  "auto",
  "website",
  "game",
  "chat",
  "thinking",
  "deep_thinking",
]);
const ALLOWED_ROLES = new Set(["user", "assistant", "system"]);
const ALLOWED_STATUSES = new Set<CloudMessageStatus>([
  "streaming",
  "completed",
  "error",
  "interrupted",
]);
const ALLOWED_PREVIEW_TYPES = new Set<ArtifactPreviewType>(["react", "html", "game"]);

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function jsonOk(request: Request, env: ConversationsEnv, data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: apiHeaders(request, env, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    }),
  });
}

/**
 * Escapes PostgREST `ilike` pattern special characters so user search queries
 * behave as literal case-insensitive substring searches with zero wildcard injection.
 */
export function escapePostgrestIlike(raw: string): string {
  return raw
    .trim()
    .slice(0, 160)
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_")
    .replace(/[*(),]/g, " ")
    .trim();
}

async function verifyConversationOwner(
  env: ConversationsEnv,
  conversationId: string,
  userId: string,
): Promise<CloudConversationRow | null> {
  const rows = await sbJson<CloudConversationRow[]>(
    env,
    `conversations?select=*&id=${eq(conversationId)}&user_id=${eq(userId)}&limit=1`,
  );
  return rows[0] ?? null;
}

/** True when a conversation with this id exists and is owned by a different user. */
export async function conversationIdOwnedByOther(
  env: ConversationsEnv,
  conversationId: string,
  userId: string,
): Promise<boolean> {
  const rows = await sbJson<Array<{ user_id: string }>>(
    env,
    `conversations?select=user_id&id=${eq(conversationId)}&limit=1`,
  );
  const owner = rows[0]?.user_id;
  return typeof owner === "string" && owner !== userId;
}

/** True when a message with this id exists in a different conversation. */
export async function messageIdInOtherConversation(
  env: ConversationsEnv,
  messageId: string,
  conversationId: string,
): Promise<boolean> {
  const rows = await sbJson<Array<{ conversation_id: string }>>(
    env,
    `messages?select=conversation_id&id=${eq(messageId)}&limit=1`,
  );
  const current = rows[0]?.conversation_id;
  return typeof current === "string" && current !== conversationId;
}

export async function handleConversations(
  request: Request,
  env: ConversationsEnv,
  ctx: HandlerContext = {},
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: apiHeaders(request, env) });
  }
  if (rejectedOrigin(request, env)) {
    return jsonError(request, env, 403, "Origin is not allowed.");
  }
  if (!supabaseConfigured(env)) {
    return jsonError(request, env, 503, "Cloud database is not configured on this server.", "cloud_disabled");
  }

  const limited = await enforceRateLimit(
    request,
    env,
    "conversations",
    clientIp(request, env),
    180,
    60_000,
    "Too many requests. Please slow down.",
  );
  if (limited) return limited;

  // Query-token fallback is accepted ONLY for the sendBeacon interrupt route
  // (navigator.sendBeacon cannot attach an Authorization header). Every other
  // route requires the header so tokens never end up in URLs / access logs.
  const url = new URL(request.url);
  let effectiveRequest = request;
  const isBeaconInterrupt =
    request.method === "POST" && /^\/api\/conversations\/[^/]+\/interrupt\/?$/.test(url.pathname);
  if (isBeaconInterrupt && !request.headers.get("authorization") && url.searchParams.get("access_token")) {
    const headers = new Headers(request.headers);
    headers.set("Authorization", `Bearer ${url.searchParams.get("access_token")}`);
    effectiveRequest = new Request(request.url, {
      method: request.method,
      headers,
      body: request.body,
      // @ts-expect-error duplex required by Node/undici when forwarding ReadableStream body
      duplex: "half",
    });
  }

  const auth = await resolveAuth(effectiveRequest, env, ctx);
  if (!auth) return jsonError(request, env, 401, "Sign in to access conversations.");
  if (auth.profile.status !== "active") {
    return jsonError(request, env, 403, "This account is blocked.", "account_blocked");
  }
  const userId = auth.profile.id;

  const segments = url.pathname
    .replace(/^\/api\/conversations\/?/, "")
    .split("/")
    .filter(Boolean)
    .map((s) => decodeURIComponent(s));

  try {
    // =========================================================================
    // Root collection: /api/conversations
    // =========================================================================
    if (segments.length === 0) {
      if (request.method === "GET") {
        const rawQuery = url.searchParams.get("q")?.trim() ?? "";
        const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 60));

        // Phase 11.4: Honest PostgreSQL `ilike` search over conversation titles + message contents
        if (rawQuery) {
          const safeQ = escapePostgrestIlike(rawQuery);
          if (!safeQ) {
            return jsonOk(request, env, { conversations: [], hits: [] });
          }
          const pattern = encodeURIComponent(`*${safeQ}*`);

          const [titleMatches, messageMatches] = await Promise.all([
            sbJson<CloudConversationRow[]>(
              env,
              `conversations?select=*&user_id=${eq(userId)}&archived=eq.false&title=ilike.${pattern}&order=updated_at.desc&limit=${limit}`,
            ),
            sbJson<Array<CloudMessageRow & { conversations: CloudConversationRow | CloudConversationRow[] }>>(
              env,
              `messages?select=*,conversations!inner(*)&conversations.user_id=${eq(userId)}&conversations.archived=eq.false&content=ilike.${pattern}&order=created_at.desc&limit=${limit}`,
            ),
          ]);

          const convMap = new Map<string, CloudConversationRow>();
          const hits: CloudSearchHitDto[] = [];
          const titleMatchedIds = new Set<string>();

          for (const conv of titleMatches) {
            convMap.set(conv.id, conv);
            titleMatchedIds.add(conv.id);
          }

          const convWithMessageHit = new Set<string>();
          for (const row of messageMatches) {
            const conv = Array.isArray(row.conversations) ? row.conversations[0] : row.conversations;
            if (!conv) continue;
            convMap.set(conv.id, conv);
            convWithMessageHit.add(conv.id);
            const { conversations: _joined, ...msgOnly } = row;
            hits.push({
              conversation: conv,
              message: msgOnly,
              matchedIn: titleMatchedIds.has(conv.id) ? "both" : "message",
            });
          }

          for (const conv of titleMatches) {
            if (!convWithMessageHit.has(conv.id)) {
              hits.push({
                conversation: conv,
                message: null,
                matchedIn: "title",
              });
            }
          }

          return jsonOk(request, env, {
            conversations: [...convMap.values()],
            hits: hits.slice(0, limit),
          });
        }

        const conversations = await sbJson<CloudConversationRow[]>(
          env,
          `conversations?select=*&user_id=${eq(userId)}&archived=eq.false&order=pinned.desc,updated_at.desc&limit=${limit}`,
        );
        return jsonOk(request, env, { conversations });
      }

      if (request.method === "POST") {
        const parsed = await readJsonBody(request);
        if (!parsed.ok || !isObject(parsed.value)) {
          return jsonError(request, env, 400, "Invalid JSON body.");
        }
        const b = parsed.value;
        const id = typeof b.id === "string" && UUID_RE.test(b.id) ? b.id : crypto.randomUUID();
        // Upsert-by-id must never take over another user's row (merge-duplicates
        // would rewrite user_id). Reject ids that already belong to someone else.
        if (await conversationIdOwnedByOther(env, id, userId)) {
          return jsonError(request, env, 409, "This conversation id is already in use.", "id_conflict");
        }
        const title =
          typeof b.title === "string" && b.title.trim()
            ? b.title.trim().slice(0, 160)
            : "گفتگوی جدید";
        const mode: ConversationMode =
          typeof b.mode === "string" && ALLOWED_MODES.has(b.mode as ConversationMode)
            ? (b.mode as ConversationMode)
            : "auto";
        const modelId = typeof b.modelId === "string" ? b.modelId.slice(0, 160) : null;
        const providerId = typeof b.providerId === "string" ? b.providerId.slice(0, 160) : null;
        const pinned = Boolean(b.pinned);
        const nowIso = new Date().toISOString();

        const rows = await sbJson<CloudConversationRow[]>(env, "conversations?on_conflict=id", {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=representation" },
          body: JSON.stringify([
            {
              id,
              user_id: userId,
              title,
              mode,
              model_id: modelId,
              provider_id: providerId,
              pinned,
              archived: false,
              updated_at: nowIso,
            },
          ]),
        });
        return jsonOk(request, env, { conversation: rows[0] ?? null }, 201);
      }

      return jsonError(request, env, 405, "Method not allowed.");
    }

    // =========================================================================
    // Single conversation: /api/conversations/:id[...]
    // =========================================================================
    const conversationId = segments[0]!;
    if (!UUID_RE.test(conversationId)) {
      return jsonError(request, env, 400, "Conversation ID must be a valid UUID.");
    }

    if (segments.length === 1) {
      if (request.method === "GET") {
        const conv = await verifyConversationOwner(env, conversationId, userId);
        if (!conv) return jsonError(request, env, 404, "Conversation not found.");
        const [messages, artifacts] = await Promise.all([
          sbJson<CloudMessageRow[]>(
            env,
            `messages?select=*&conversation_id=${eq(conversationId)}&order=created_at.asc`,
          ),
          sbJson<CloudProjectArtifactRow[]>(
            env,
            `project_artifacts?select=*&conversation_id=${eq(conversationId)}&order=version.desc`,
          ),
        ]);
        return jsonOk(request, env, { conversation: conv, messages, artifacts });
      }

      if (request.method === "PATCH") {
        const conv = await verifyConversationOwner(env, conversationId, userId);
        if (!conv) return jsonError(request, env, 404, "Conversation not found.");
        const parsed = await readJsonBody(request);
        if (!parsed.ok || !isObject(parsed.value)) {
          return jsonError(request, env, 400, "Invalid JSON body.");
        }
        const b = parsed.value;
        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (typeof b.title === "string" && b.title.trim()) patch.title = b.title.trim().slice(0, 160);
        if (typeof b.mode === "string" && ALLOWED_MODES.has(b.mode as ConversationMode)) patch.mode = b.mode;
        if (typeof b.modelId === "string" || b.modelId === null) patch.model_id = b.modelId;
        if (typeof b.providerId === "string" || b.providerId === null) patch.provider_id = b.providerId;
        if (typeof b.pinned === "boolean") patch.pinned = b.pinned;
        if (typeof b.archived === "boolean") patch.archived = b.archived;

        const rows = await sbJson<CloudConversationRow[]>(
          env,
          `conversations?id=${eq(conversationId)}&user_id=${eq(userId)}`,
          {
            method: "PATCH",
            headers: { Prefer: "return=representation" },
            body: JSON.stringify(patch),
          },
        );
        return jsonOk(request, env, { conversation: rows[0] ?? conv });
      }

      if (request.method === "DELETE") {
        const res = await sbFetch(
          env,
          `conversations?id=${eq(conversationId)}&user_id=${eq(userId)}`,
          { method: "DELETE" },
        );
        if (!res.ok) {
          return jsonError(request, env, 502, "Failed to delete conversation.");
        }
        return jsonOk(request, env, { ok: true });
      }

      return jsonError(request, env, 405, "Method not allowed.");
    }

    // Verify ownership for all sub-routes
    const conv = await verifyConversationOwner(env, conversationId, userId);
    if (!conv) return jsonError(request, env, 404, "Conversation not found.");

    const sub = segments[1];

    // =========================================================================
    // Messages: /api/conversations/:id/messages[/:messageId]
    // =========================================================================
    if (sub === "messages") {
      if (segments.length === 2 && request.method === "GET") {
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 100));
        const messages = await sbJson<CloudMessageRow[]>(
          env,
          `messages?select=*&conversation_id=${eq(conversationId)}&order=created_at.asc&limit=${limit}`,
        );
        return jsonOk(request, env, { messages });
      }

      if (segments.length === 2 && request.method === "POST") {
        const parsed = await readJsonBody(request);
        if (!parsed.ok || !isObject(parsed.value)) {
          return jsonError(request, env, 400, "Invalid JSON body.");
        }
        const b = parsed.value;
        const id = typeof b.id === "string" && UUID_RE.test(b.id) ? b.id : crypto.randomUUID();
        // A client-supplied message id may only update a message that already
        // lives in this (verified-owned) conversation; otherwise merge-duplicates
        // would move another conversation's message here.
        if (await messageIdInOtherConversation(env, id, conversationId)) {
          return jsonError(request, env, 409, "This message id is already in use.", "id_conflict");
        }
        const role =
          typeof b.role === "string" && ALLOWED_ROLES.has(b.role)
            ? (b.role as "user" | "assistant" | "system")
            : "user";
        const content = typeof b.content === "string" ? b.content : "";
        const reasoning = typeof b.reasoning === "string" ? b.reasoning : null;
        const files = Array.isArray(b.files) ? b.files : [];
        const status: CloudMessageStatus =
          typeof b.status === "string" && ALLOWED_STATUSES.has(b.status as CloudMessageStatus)
            ? (b.status as CloudMessageStatus)
            : "completed";
        const tokensUsed = Math.max(0, Math.floor(Number(b.tokensUsed) || 0));
        const parentId = typeof b.parentId === "string" && UUID_RE.test(b.parentId) ? b.parentId : null;
        const modelId = typeof b.modelId === "string" ? b.modelId.slice(0, 160) : null;

        const rows = await sbJson<CloudMessageRow[]>(env, "messages?on_conflict=id", {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=representation" },
          body: JSON.stringify([
            {
              id,
              conversation_id: conversationId,
              parent_id: parentId,
              role,
              content,
              reasoning,
              files,
              status,
              tokens_used: tokensUsed,
              model_id: modelId,
            },
          ]),
        });

        await sbFetch(env, `conversations?id=${eq(conversationId)}&user_id=${eq(userId)}`, {
          method: "PATCH",
          body: JSON.stringify({ updated_at: new Date().toISOString() }),
        }).catch(() => undefined);

        return jsonOk(request, env, { message: rows[0] ?? null }, 201);
      }

      if (segments.length === 3 && request.method === "PATCH") {
        const messageId = segments[2]!;
        if (!UUID_RE.test(messageId)) {
          return jsonError(request, env, 400, "Message ID must be a valid UUID.");
        }
        const parsed = await readJsonBody(request);
        if (!parsed.ok || !isObject(parsed.value)) {
          return jsonError(request, env, 400, "Invalid JSON body.");
        }
        const b = parsed.value;
        const patch: Record<string, unknown> = {};
        if (typeof b.content === "string") patch.content = b.content;
        if (typeof b.reasoning === "string" || b.reasoning === null) patch.reasoning = b.reasoning;
        if (Array.isArray(b.files)) patch.files = b.files;
        if (typeof b.status === "string" && ALLOWED_STATUSES.has(b.status as CloudMessageStatus)) {
          patch.status = b.status;
        }
        if (typeof b.tokensUsed === "number") {
          patch.tokens_used = Math.max(0, Math.floor(b.tokensUsed));
        }
        const rows = await sbJson<CloudMessageRow[]>(
          env,
          `messages?id=${eq(messageId)}&conversation_id=${eq(conversationId)}`,
          {
            method: "PATCH",
            headers: { Prefer: "return=representation" },
            body: JSON.stringify(patch),
          },
        );
        return jsonOk(request, env, { message: rows[0] ?? null });
      }
    }

    // =========================================================================
    // Phase 9: Stream interruption beacon (/api/conversations/:id/interrupt)
    // =========================================================================
    if (sub === "interrupt" && request.method === "POST") {
      const parsed = await readJsonBody(request).catch(() => ({ ok: false as const }));
      const body = parsed.ok && isObject(parsed.value) ? parsed.value : {};
      const messageId = typeof body.messageId === "string" && UUID_RE.test(body.messageId) ? body.messageId : null;
      const partialContent = typeof body.content === "string" ? body.content : undefined;

      if (messageId) {
        const patch: Record<string, unknown> = { status: "interrupted" };
        if (partialContent !== undefined) patch.content = partialContent;
        await sbFetch(
          env,
          `messages?id=${eq(messageId)}&conversation_id=${eq(conversationId)}`,
          { method: "PATCH", body: JSON.stringify(patch) },
        );
      } else {
        await sbFetch(
          env,
          `messages?conversation_id=${eq(conversationId)}&status=eq.streaming`,
          { method: "PATCH", body: JSON.stringify({ status: "interrupted" }) },
        );
      }
      return jsonOk(request, env, { ok: true, status: "interrupted" });
    }

    // =========================================================================
    // Phase 5: Versioned Project Artifacts (/api/conversations/:id/artifacts)
    // =========================================================================
    if (sub === "artifacts") {
      if (segments.length === 2 && request.method === "GET") {
        const currentOnly = url.searchParams.get("current") === "1";
        // History listing is bounded (default 50, max 200) so a long-lived
        // project cannot produce an unbounded response.
        const requestedLimit = Math.floor(Number(url.searchParams.get("limit")) || 0);
        const historyLimit = requestedLimit > 0 ? Math.min(requestedLimit, 200) : 50;
        const query = currentOnly
          ? `project_artifacts?select=*&conversation_id=${eq(conversationId)}&is_current=eq.true&order=version.desc&limit=1`
          : `project_artifacts?select=*&conversation_id=${eq(conversationId)}&order=version.desc&limit=${historyLimit}`;
        const artifacts = await sbJson<CloudProjectArtifactRow[]>(env, query);
        return jsonOk(request, env, {
          artifacts,
          latest: artifacts[0] ?? null,
        });
      }

      if (segments.length === 2 && request.method === "POST") {
        const parsed = await readJsonBody(request);
        if (!parsed.ok || !isObject(parsed.value)) {
          return jsonError(request, env, 400, "Invalid JSON body.");
        }
        const b = parsed.value;
        const codeContent = typeof b.codeContent === "string" ? b.codeContent : "";
        if (!codeContent.trim()) {
          return jsonError(request, env, 400, "codeContent is required.");
        }
        const filePath =
          typeof b.filePath === "string" && b.filePath.trim()
            ? b.filePath.trim().slice(0, 180)
            : "App.tsx";
        const previewType: ArtifactPreviewType =
          typeof b.previewType === "string" && ALLOWED_PREVIEW_TYPES.has(b.previewType as ArtifactPreviewType)
            ? (b.previewType as ArtifactPreviewType)
            : "react";
        const messageId = typeof b.messageId === "string" && UUID_RE.test(b.messageId) ? b.messageId : null;
        const files = Array.isArray(b.files) ? b.files : [];

        // One transaction: lock the conversation, compute version = max + 1, clear
        // the previous current row and insert the new one. Reading the max and
        // inserting in separate requests let two concurrent saves create the same
        // version and leave two `is_current` rows (migration 0017 adds the unique
        // indexes that make this impossible; this RPC is the normal path).
        let inserted: CloudProjectArtifactRow[];
        try {
          inserted = await sbJson<CloudProjectArtifactRow[]>(env, "rpc/append_project_artifact", {
            method: "POST",
            body: JSON.stringify({
              p_conversation_id: conversationId,
              p_message_id: messageId,
              p_file_path: filePath,
              p_code_content: codeContent,
              p_files: files,
              p_preview_type: previewType,
            }),
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (/not found/i.test(message)) {
            return jsonError(request, env, 404, "Conversation not found.");
          }
          throw error;
        }
        return jsonOk(request, env, { artifact: inserted[0] ?? null }, 201);
      }

      if (segments.length === 4 && segments[3] === "activate" && request.method === "POST") {
        const artifactId = segments[2]!;
        if (!UUID_RE.test(artifactId)) {
          return jsonError(request, env, 400, "Artifact ID must be a valid UUID.");
        }
        // Atomic rollback: the previous current row is cleared and the target is
        // promoted in one transaction, scoped to this conversation.
        let updated: CloudProjectArtifactRow[];
        try {
          updated = await sbJson<CloudProjectArtifactRow[]>(env, "rpc/activate_project_artifact", {
            method: "POST",
            body: JSON.stringify({ p_conversation_id: conversationId, p_artifact_id: artifactId }),
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (/does not belong|not found/i.test(message)) {
            return jsonError(request, env, 404, "Artifact not found.");
          }
          throw error;
        }
        return jsonOk(request, env, { artifact: updated[0] ?? null });
      }
    }

    return jsonError(request, env, 404, "Endpoint not found.");
  } catch (err) {
    console.error("[conversations] API error:", err instanceof Error ? err.message : err);
    return jsonError(request, env, 502, "Cloud database request failed.");
  }
}
