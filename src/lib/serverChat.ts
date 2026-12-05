// Shared logic serverChat; change this helper here and update callers if its contract changes.
import { currentAccessToken, getSupabaseAsync } from "@/lib/supabase";
import { classifyHttpStatus, makeApiError, type ApiError } from "@/lib/http";
import { redactSecrets } from "@/lib/errors";
import { STREAM_IDLE_MS, createIdleWatchdog } from "@/lib/idleWatchdog";
import { SSEDecoder, parseStreamEvent, type SSEEvent } from "@/lib/sse";
import type { ChatParams, SkillId, SkillMode, StreamDelta, StreamUsage } from "@/lib/types";

export interface ServerBilling {
  /** Credits actually charged for this reply (0 for BYOK / aborted / free). */
  charged: number;
  /** Remaining balance after settlement, when the server knows it. */
  balance: number | null;
  source: "site" | "byok";
}

export interface ServerChatResult {
  text: string;
  reasoning: string;
  usage: StreamUsage;
  latencyMs: number;
  firstTokenMs?: number;
  finishReason?: string;
  /**
   * True when the stream ended the way a stream ends: a finish reason or `[DONE]` arrived. False means the
   * connection just stopped (a platform time limit, a proxy, the network) and the reply may be incomplete.
   */
  terminated?: boolean;
  /** Exact charge reported by the server in the terminal `billing` frame. */
  billing?: ServerBilling;
  previewIntent?: boolean;
  previewCategory?: string;
  skillId?: SkillId;
  skillSourcesCount?: number;
}

export interface ServerChatOptions {
  modelId: string;
  routerId?: string;
  messages: { role: string; content: string }[];
  params: ChatParams;
  skillMode?: SkillMode;
  /** True when this request carries on a reply that was cut off inside a code block. */
  continueInFence?: boolean;
  signal: AbortSignal;
  onDelta: (delta: StreamDelta) => void;
  onPreviewIntent?: (enabled: boolean, category?: string) => void;
  onSkillResolved?: (skillId: SkillId, sourcesCount: number) => void;
}

export interface BackendSearchSource {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export interface BackendPreviewIntent {
  needsPreview: boolean;
  category: string;
  source?: string;
  skillId?: SkillId;
  skillSource?: string;
  webSources?: BackendSearchSource[];
  imageAssets?: Array<{ title: string; url: string }>;
  systemPrompt?: string;
  /** Backwards-compatible alias for systemPrompt. */
  builderSystemPrompt?: string;
}

/**
 * Reads the terminal `event: billing` frame the backend appends after `[DONE]`.
 * Anything unrecognized is ignored, so an older server simply yields no charge.
 */
function parseBillingEvent(event: SSEEvent): ServerBilling | null {
  if (event.event !== "billing") return null;
  let payload: unknown;
  try {
    payload = JSON.parse(event.data);
  } catch {
    return null;
  }
  const root = payload as { billing?: { charged?: unknown; balance?: unknown; source?: unknown } } | null;
  const billing = root?.billing;
  if (!billing || typeof billing.charged !== "number" || !Number.isFinite(billing.charged)) return null;
  return {
    charged: billing.charged,
    balance: typeof billing.balance === "number" && Number.isFinite(billing.balance) ? billing.balance : null,
    source: billing.source === "byok" ? "byok" : "site",
  };
}

function parseSkillIdHeader(raw: string | null): SkillId | undefined {
  if (
    raw === "website" ||
    raw === "game" ||
    raw === "chat" ||
    raw === "deep_thinking" ||
    raw === "other"
  ) {
    return raw;
  }
  return undefined;
}

/**
 * Calls the same-origin backend `/api/preview-intent` endpoint to classify the
 * request (`website`, `game`, `chat`, `deep_thinking`, `other`) and return the
 * selected external skills system prompt + preview-slider decision.
 */
/** The classification is a nicety; the message itself must never wait longer than this for it. */
export const PREVIEW_INTENT_TIMEOUT_MS = 8_000;

export async function checkBackendPreviewIntent(
  messages: { role: string; content: string; hasImages?: boolean }[],
  signal?: AbortSignal,
  skillMode: SkillMode = "auto",
  options: { hasProject?: boolean; timeoutMs?: number } = {},
): Promise<BackendPreviewIntent | null> {
  // Own-key chats call this BEFORE the provider is contacted, so a slow or unreachable classifier (an LLM call plus
  // a possible web search on the server) used to hold the user's message back, sometimes for tens of seconds,
  // before anything was sent at all. After the limit the message goes out without the extra skill prompt.
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), options.timeoutMs ?? PREVIEW_INTENT_TIMEOUT_MS);
  const forwardAbort = () => timeout.abort();
  signal?.addEventListener("abort", forwardAbort, { once: true });
  // A signal that was aborted before we started never fires its event again.
  if (signal?.aborted) timeout.abort();
  try {
    const token = await currentAccessToken().catch(() => null);
    const response = await fetch("/api/preview-intent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        skillMode,
        // The server only sees the last few messages: say outright that this conversation has a project, so an
        // edit far down a long chat is not mistaken for a first build (and given the heavy design skills).
        ...(options.hasProject ? { hasProject: true } : {}),
        messages: messages.slice(-16).map((m) => ({
          role: m.role,
          content: typeof m.content === "string" ? m.content : "",
          ...(m.hasImages ? { hasImages: true } : {}),
        })),
      }),
      signal: timeout.signal,
      cache: "no-store",
    });
    if (!response.ok) return null;
    const data = (await response.json().catch(() => null)) as
      | {
          needsPreview?: unknown;
          category?: unknown;
          source?: unknown;
          skillId?: unknown;
          skillSource?: unknown;
          webSources?: unknown;
          imageAssets?: unknown;
          systemPrompt?: unknown;
          builderSystemPrompt?: unknown;
        }
      | null;
    if (!data || typeof data.needsPreview !== "boolean") return null;
    const skillId = parseSkillIdHeader(typeof data.skillId === "string" ? data.skillId : null);
    const systemPrompt =
      typeof data.systemPrompt === "string"
        ? data.systemPrompt
        : typeof data.builderSystemPrompt === "string"
          ? data.builderSystemPrompt
          : undefined;
    return {
      needsPreview: data.needsPreview,
      category: typeof data.category === "string" ? data.category : "none",
      source: typeof data.source === "string" ? data.source : undefined,
      skillId,
      skillSource: typeof data.skillSource === "string" ? data.skillSource : undefined,
      webSources: Array.isArray(data.webSources) ? (data.webSources as BackendSearchSource[]) : [],
      imageAssets: Array.isArray(data.imageAssets)
        ? (data.imageAssets as Array<{ title: string; url: string }>)
        : [],
      systemPrompt,
      builderSystemPrompt: systemPrompt,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", forwardAbort);
  }
}

interface ErrorPayload {
  error?: { message?: string; code?: string; status?: number };
}

function messageFor(status: number): string {
  if (status === 401) return "error.signInRequired";
  if (status === 403) return "error.accountBlocked";
  if (status === 429) return "error.quotaReached";
  if (status === 404) return "error.modelUnavailable";
  return "error.generic";
}

/**
 * Stream a site model through our same-origin `/api/chat` proxy.
 *
 * The browser sends only { model, messages, params } — never a key or a base
 * URL. The server authenticates the session, checks the quota, rotates the
 * provider key and normalizes the upstream stream to OpenAI SSE.
 */
export async function streamServerChat(options: ServerChatOptions): Promise<ServerChatResult> {
  const token = await currentAccessToken();
  if (!token) throw makeApiError("auth", "error.signInRequired");

  const started = performance.now();
  let firstTokenMs: number | undefined;

  // No client-side idempotency key: the server mints its own billing id for
  // every attempt, so a retried send is held and charged for the upstream call
  // it actually makes.

  const requestBody = JSON.stringify({
    model: options.modelId,
    ...(options.routerId ? { routerId: options.routerId } : {}),
    messages: options.messages.map((message) => ({ role: message.role, content: message.content })),
    temperature: options.params.temperature,
    top_p: options.params.topP,
    max_tokens: options.params.maxTokens,
    ...(options.skillMode && options.skillMode !== "auto" ? { skillMode: options.skillMode } : {}),
    ...(options.continueInFence ? { continueInFence: true } : {}),
    stream: true,
  });

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal.addEventListener("abort", onAbort, { once: true });

  const sendRequest = async (accessToken: string): Promise<Response> =>
    fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        Authorization: `Bearer ${accessToken}`,
      },
      body: requestBody,
      signal: controller.signal,
      cache: "no-store",
    });

  let response: Response;
  try {
    response = await sendRequest(token);
    // If the access token expired just before sending, silently refresh once
    // and retry so the user doesn't hit an unnecessary 401 error.
    if (response.status === 401 && !options.signal.aborted) {
      const supabase = await getSupabaseAsync();
      const refreshed = supabase ? await supabase.auth.refreshSession().catch(() => null) : null;
      const freshToken = refreshed?.data?.session?.access_token;
      if (freshToken && freshToken !== token) {
        await response.body?.cancel().catch(() => undefined);
        response = await sendRequest(freshToken);
      }
    }
  } catch {
    options.signal.removeEventListener("abort", onAbort);
    if (options.signal.aborted) throw makeApiError("unknown", "aborted");
    throw makeApiError("network", "error.network");
  }

  if (!response.ok) {
    options.signal.removeEventListener("abort", onAbort);
    const payload = (await response.json().catch(() => null)) as ErrorPayload | null;
    const kind = classifyHttpStatus(response.status);
    const code = payload?.error?.code;
    // Failover-exhaustion / model-gone codes surface as one calm localized
    // sentence — never the raw upstream/gateway wording.
    const localized =
      code === "model_unavailable" || code === "router_failover_exhausted"
        ? "error.modelUnavailable"
        : payload?.error?.message || messageFor(response.status);
    const err = makeApiError(kind, localized, response.status) as ApiError & {
      code?: string;
    };
    err.code = payload?.error?.code;
    throw err;
  }

  const previewIntentHeader = response.headers.get("x-preview-intent");
  const previewIntent = previewIntentHeader === "1";
  const previewCategory = response.headers.get("x-preview-category") ?? undefined;
  if (previewIntentHeader !== null) {
    options.onPreviewIntent?.(previewIntent, previewCategory);
  }
  const skillId = parseSkillIdHeader(
    response.headers.get("x-skill-category") ?? response.headers.get("x-skill-id"),
  );
  const skillNamesHeader = response.headers.get("x-skill-names") ?? "";
  const skillSourcesCount = skillNamesHeader
    ? skillNamesHeader.split(",").map((s) => s.trim()).filter(Boolean).length
    : 0;
  if (skillId) {
    options.onSkillResolved?.(skillId, skillSourcesCount);
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json") && !contentType.includes("event-stream")) {
    options.signal.removeEventListener("abort", onAbort);
    const payload = (await response.json().catch(() => null)) as {
      choices?: { message?: { content?: string } }[];
      usage?: StreamUsage & { prompt_tokens?: number; completion_tokens?: number };
      billing?: { charged?: unknown; balance?: unknown; source?: unknown };
    } | null;
    const text = payload?.choices?.[0]?.message?.content ?? "";
    const normalizedUsage: StreamUsage = {
      promptTokens: payload?.usage?.promptTokens ?? payload?.usage?.prompt_tokens,
      completionTokens: payload?.usage?.completionTokens ?? payload?.usage?.completion_tokens,
    };
    const jsonBilling = payload?.billing;
    return {
      text,
      reasoning: "",
      usage: normalizedUsage,
      latencyMs: Math.round(performance.now() - started),
      terminated: true,
      previewIntent,
      previewCategory,
      skillId,
      skillSourcesCount,
      ...(jsonBilling && typeof jsonBilling.charged === "number"
        ? {
            billing: {
              charged: jsonBilling.charged,
              balance: typeof jsonBilling.balance === "number" ? jsonBilling.balance : null,
              source: jsonBilling.source === "byok" ? ("byok" as const) : ("site" as const),
            },
          }
        : {}),
    };
  }

  const reader = response.body?.getReader();
  if (!reader) {
    options.signal.removeEventListener("abort", onAbort);
    throw makeApiError("unknown", "error.generic");
  }

  const decoder = new TextDecoder();
  const sse = new SSEDecoder();
  let text = "";
  let reasoning = "";
  let usage: StreamUsage = {};
  let finishReason: string | undefined;
  let idleTimedOut = false;
  let sawDone = false;

  // Time spent in the background does not count towards the 90 s of silence.
  const watchdog = createIdleWatchdog(STREAM_IDLE_MS, () => {
    idleTimedOut = true;
    controller.abort();
  });

  let billing: ServerBilling | undefined;
  const consume = (event: SSEEvent) => {
    const bill = parseBillingEvent(event);
    if (bill) {
      billing = bill;
      return;
    }
    if (event.data.trim() === "[DONE]") sawDone = true;
    const delta = parseStreamEvent("openai", event, "choices[0].delta.content");
    if (!delta) return;
    if (delta.error) {
      throw makeApiError("server", redactSecrets(delta.error));
    }
    if (delta.text) {
      if (firstTokenMs === undefined) firstTokenMs = Math.round(performance.now() - started);
      text += delta.text;
    }
    if (delta.reasoning) reasoning += delta.reasoning;
    if (delta.usage) usage = { ...usage, ...delta.usage };
    if (delta.finish) finishReason = delta.finish;
    options.onDelta(delta);
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      watchdog.reset();
      const chunk = decoder.decode(value, { stream: true });
      if (!chunk) continue;
      for (const event of sse.push(chunk)) consume(event);
    }
    const tail = decoder.decode();
    if (tail) for (const event of sse.push(tail)) consume(event);
    for (const event of sse.flush()) consume(event);
  } catch (error) {
    if (options.signal.aborted) {
      return {
        text,
        reasoning,
        usage,
        latencyMs: Math.round(performance.now() - started),
        firstTokenMs,
        finishReason: "aborted",
        ...(billing ? { billing } : {}),
      };
    }
    if (idleTimedOut) {
      throw makeApiError("timeout", `The stream stalled for ${Math.round(STREAM_IDLE_MS / 1000)} seconds and was stopped.`);
    }
    if (error instanceof Error && "kind" in error) throw error;
    throw makeApiError("network", "error.network");
  } finally {
    watchdog.stop();
    options.signal.removeEventListener("abort", onAbort);
  }

  return {
    text,
    reasoning,
    usage,
    latencyMs: Math.round(performance.now() - started),
    firstTokenMs,
    finishReason,
    terminated: Boolean(finishReason) || sawDone,
    previewIntent,
    previewCategory,
    skillId,
    skillSourcesCount,
    ...(billing ? { billing } : {}),
  };
}
