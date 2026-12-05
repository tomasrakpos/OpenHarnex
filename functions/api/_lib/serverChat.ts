// Shared server logic serverChat; update API callers when changing its contract.
import { getSettings, resolveAuth, type AppSettingsRow, type AuthContext, type AuthEnv, type ProfileRow } from "./auth";
import { resolveApiTokenAuth } from "./tokenAuth";
import {
  CreditEngineUnavailableError,
  creditsExhaustedResponse,
  estimateTokensFromLength,
  formatCredits,
  releaseCreditReservation,
  reserveUserCredits,
  retryReleaseInBackground,
  type CreditReservationHandle,
} from "./credits";
import {
  loadBillingContext,
  policyFor,
  pricingKey,
  PricingUnavailableError,
  requirePricing,
  settleBillableRequest,
  type AuxiliaryCall,
  type BillableRequest,
  type BillingContext,
  type RequestOutcome,
  type SettlementSummary,
} from "./billing";
import { Decimal } from "./decimal";
import {
  conservativeTokenEstimate,
  estimateReservationHold,
  expectedOutputTokens,
  IMAGE_TOKEN_ALLOWANCE,
  type ModelPricing,
} from "./pricing";
import { emptyUsage, type NormalizedUsage } from "./usageAdapters";
import { decryptSecret } from "./crypto";
import {
  createRuntimeSkillReader,
  injectSkillSystemPrompt,
  normalizeSkillMode,
  resolveSkillExecution,
  skillResponseHeaders,
  tryExecuteSkillModeB,
  type ClassifierCaller,
  type SkillMode,
  type SkillRuntimeEnv,
  CLASSIFIER_MAX_OUTPUT_TOKENS,
  type ClassifierCall,
} from "./skills";
import { listProviderKeys, callWithRotation, type ApiFormat, type ProviderRow, type RotationEnv } from "./providerKeys";
import { resolveRouterForChat, type ResolvedRouterMember } from "./routersHandler";
import {
  buildUpstreamRequest,
  normalizeJson,
  pipeNormalizedStream,
  type ChatBody,
  type NormalizedJson,
} from "./upstream";
import { checkQuota, estimateMessageTokens, estimateTokens, recordUsage, UsageUnavailableError } from "./usage";
import {
  defaultAuthForFormat,
  getUserModelForProvider,
  getUserModelWithProvider,
  getUserProvider,
  sanitizeExtraHeaders,
  userProviderToProviderRow,
} from "./userProviders";
import { sbJson } from "./supabase";
import { safeFetch, validateProviderBaseUrl, type ProviderFormat } from "./urlGuard";
import { apiHeaders, clientIp, jsonError, readJsonBody, rejectedOrigin } from "../security";
import { enforceRateLimit, type RateLimitEnv } from "./rateLimit";
import { runInBackground, type HandlerContext } from "./background";
import {
  executeWithRouterFailover,
  ROUTER_MAX_FAILOVER_ATTEMPTS,
  RouterScheduler,
} from "../../../src/lib/routerEngine";
import { filterChatText } from "../../../src/lib/chatChannels";

const serverRouterScheduler = new RouterScheduler();

export type ChatEnv = AuthEnv &
  RateLimitEnv &
  RotationEnv &
  SkillRuntimeEnv & {
    MASTER_ENCRYPTION_KEY?: string;
  };

export type BillingSource = "site" | "byok";

/**
 * Authoritative server-side billing rule:
 * - Default website catalog models (`"site"`) deduct user credits.
 * - User-added providers / BYOK models (`"byok"`) NEVER deduct user credits.
 */
export function shouldChargeCredits(source: BillingSource): boolean {
  return source === "site";
}

/**
 * Router members must fail fast: if the first member cannot produce a response
 * within 8 seconds, the failover chain moves to the next provider instead of
 * leaving the user staring at a spinner. (The timer covers the wait for
 * response headers; an established SSE stream is never cut by it.)
 */
// Phase 6.3: Sub-5s router upstream timeout so stalled/429 providers fail over rapidly (< 5s) -- for a SHORT prompt.
const ROUTER_UPSTREAM_TIMEOUT_MS = 4_500;

/**
 * The edge platform wants the first byte of a response within ~25 s; every router attempt shares that budget.
 */
const FIRST_BYTE_BUDGET_MS = 23_000;

/**
 * How long one router member may take to START answering.
 *
 * A fixed 4.5 s is right for "hello" and impossible for a build request: the time to the first byte grows with the
 * size of the prompt, so as a project grew to tens of kilobytes (and the design skills were added on top) every
 * member "timed out", the router ran out of members and answered "the model is busy". The wait now scales with the
 * prompt (still 4.5 s for a tiny one), is shorter for each later attempt, and never uses more than what is left
 * of the budget. Returns 0 when there is no longer enough time for another attempt.
 */
export function routerAttemptTimeoutMs(promptTokens: number, elapsedMs: number): number {
  const remaining = FIRST_BYTE_BUDGET_MS - Math.max(0, elapsedMs);
  // Less than a useful wait is left: do not start an attempt that cannot succeed.
  if (remaining < 4_500) return 0;
  const wanted = Math.min(20_000, ROUTER_UPSTREAM_TIMEOUT_MS + Math.max(0, promptTokens) * 1.5);
  // A floor of 3 s for a sensible wait, then never more than what is left (keeping 1 s to answer).
  return Math.floor(Math.min(remaining - 1_000, Math.max(3_000, Math.min(wanted, remaining * 0.6))));
}

/**
 * Billing identity of one attempt: minted by the server, never taken from the
 * client.
 *
 * `reserve_user_credits` is idempotent per `(user_id, request_id)` and answers
 * with the existing reservation whatever its status, and `settle` answers a
 * finalized reservation as a replay without charging. A client-supplied id
 * (an `x-request-id` header) could therefore be sent again to reuse a settled
 * reservation and get an upstream call for free. A fresh id per attempt means
 * every upstream call has its own hold and its own charge.
 */
function newBillingRequestId(): string {
  return crypto.randomUUID();
}

/** Best-effort admin audit trail entry; never throws. */
async function logAdminAudit(
  env: ChatEnv,
  entry: {
    scope: string;
    level?: "info" | "warn" | "error";
    providerId?: string | null;
    routerId?: string | null;
    userId?: string | null;
    message: string;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    await sbJson(env, "admin_audit_logs", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify([
        {
          scope: entry.scope,
          level: entry.level ?? "warn",
          provider_id: entry.providerId ?? null,
          router_id: entry.routerId ?? null,
          user_id: entry.userId ?? null,
          message: entry.message.slice(0, 500),
          metadata: entry.metadata ?? {},
        },
      ]),
    });
  } catch {
    // The audit log table lands with migration 0011; stay silent pre-migration.
  }
}

const billingUnavailableResponse = (request: Request, env: ChatEnv): Response =>
  jsonError(
    request,
    env,
    503,
    "Billing is temporarily unavailable. Please try again shortly.",
    "billing_unavailable",
    { "Retry-After": "30" },
  );

const usageUnavailableResponse = (request: Request, env: ChatEnv): Response =>
  jsonError(
    request,
    env,
    503,
    "Usage limits are temporarily unavailable. Please try again shortly.",
    "usage_unavailable",
    { "Retry-After": "30" },
  );

/**
 * Pricing is missing (registry not installed, or this model has no enabled
 * entry). The request is refused: a charge is never invented.
 */
const pricingUnavailableResponse = (request: Request, env: ChatEnv, error: PricingUnavailableError): Response =>
  jsonError(
    request,
    env,
    503,
    error.registryMissing
      ? "Billing is not configured: the model pricing registry is not installed (migration 0018)."
      : `Billing is not configured for this model. ${error.message}`,
    "pricing_unavailable",
  );

/**
 * The skill classifier is a paid upstream call made on the site's account, so
 * its tokens are part of the request's bill and of its hold.
 */
interface ClassifierAccounting {
  calls: AuxiliaryCall[];
  inputChars: number;
  outputTokens: number;
  record(providerId: string, upstreamId: string, usage: NormalizedUsage, inputChars: number, maxOutputTokens: number): void;
}

function createClassifierAccounting(): ClassifierAccounting {
  const accounting: ClassifierAccounting = {
    calls: [],
    inputChars: 0,
    outputTokens: 0,
    record(providerId, upstreamId, usage, inputChars, maxOutputTokens) {
      accounting.calls.push({ providerId, upstreamId, usage });
      accounting.inputChars += Math.max(0, inputChars);
      accounting.outputTokens += Math.max(0, maxOutputTokens);
    },
  };
  return accounting;
}

/** Provider key used for a dedicated `SKILL_CLASSIFIER_*` endpoint in the audit record. */
const DEDICATED_CLASSIFIER_PROVIDER = "skill-classifier";

/** Characters of text and number of images a request sends upstream. */
function requestPayloadSize(messages: unknown, tools?: unknown): { chars: number; images: number } {
  let chars = 0;
  let images = 0;
  if (Array.isArray(messages)) {
    for (const message of messages) {
      if (!message || typeof message !== "object") continue;
      const record = message as {
        role?: unknown;
        name?: unknown;
        tool_call_id?: unknown;
        content?: unknown;
        tool_calls?: unknown;
      };
      if (typeof record.role === "string") chars += record.role.length;
      if (typeof record.name === "string") chars += record.name.length;
      if (typeof record.tool_call_id === "string") chars += record.tool_call_id.length;
      if (typeof record.content === "string") {
        chars += record.content.length;
      } else if (Array.isArray(record.content)) {
        for (const part of record.content) {
          if (!part || typeof part !== "object") continue;
          const type = (part as { type?: unknown }).type;
          // An image is not text: its tokens are estimated per image instead.
          if (type === "image_url" || type === "image" || type === "input_image") {
            images += 1;
            continue;
          }
          const text = (part as { text?: unknown }).text;
          if (typeof text === "string") chars += text.length;
        }
      }
      if (record.tool_calls !== undefined) chars += JSON.stringify(record.tool_calls).length;
    }
  }
  if (tools !== undefined && tools !== null) chars += JSON.stringify(tools).length;
  return { chars, images };
}

/**
 * Conservative input-token estimate of the request as it will be sent
 * (system prompt and tool schema included). It sizes the hold and is the
 * documented fallback when the provider reports no usage; it is never
 * recorded as actual usage.
 */
function estimateRequestInputTokens(messages: unknown, tools: unknown, settings: BillingContext["settings"]): number {
  const { chars, images } = requestPayloadSize(messages, tools);
  return conservativeTokenEstimate(chars, settings.estimateCharsPerToken) + images * IMAGE_TOKEN_ALLOWANCE;
}

/** Response headers describing a settled request. No cost or margin is exposed. */
function billingHeaders(summary: SettlementSummary): Record<string, string> {
  return {
    "X-Billing-Source": "site",
    "X-Credits-Charged": summary.pending ? "pending" : formatCredits(summary.charged),
    ...(summary.balance ? { "X-Credits-Remaining": formatCredits(summary.balance) } : {}),
    "X-Billing-Usage-Source": summary.usageSource,
    "X-Billing-Settlement": summary.settlementStatus,
  };
}

export interface InlineUserProvider {
  name: string;
  baseUrl: string;
  apiFormat: ApiFormat;
  apiKey: string;
  authHeader: string | null;
  authPrefix: string | null;
  extraHeaders: Record<string, string>;
}

const MAX_MESSAGES = 120;
const MAX_MESSAGE_CHARS = 32_000;
const MAX_ELEMENT_EDIT_MESSAGE_CHARS = 64_000;
const MAX_TOTAL_CHARS = 160_000;
const MAX_TOKENS = 32_768;
const ALLOWED_ROLES = new Set(["system", "user", "assistant"]);
const ALLOWED_FORMATS = new Set<ApiFormat>(["openai", "anthropic", "gemini", "custom"]);

interface CatalogJoin {
  id: string;
  display_name: string;
  upstream_id: string;
  capabilities: string[] | null;
  site_paid?: boolean;
  model_weight?: number | string | null;
  providers: ProviderRow | ProviderRow[] | null;
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function one<T>(value: T | T[] | null): T | null {
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

function extractUpstreamError(text: string): string {
  if (!text) return "";
  try {
    const parsed = JSON.parse(text) as {
      error?: { message?: string; metadata?: { raw?: string; provider_name?: string } } | string;
      message?: string;
    };
    if (typeof parsed.error === "string") return parsed.error.slice(0, 300);
    if (parsed.error && typeof parsed.error === "object") {
      const base = typeof parsed.error.message === "string" ? parsed.error.message.trim() : "";
      const raw = typeof parsed.error.metadata?.raw === "string" ? parsed.error.metadata.raw.trim() : "";
      const prov = typeof parsed.error.metadata?.provider_name === "string" ? parsed.error.metadata.provider_name.trim() : "";
      if (raw) {
        let detail = raw.slice(0, 220);
        try {
          const inner = JSON.parse(raw) as { error?: { message?: string }; message?: string };
          if (typeof inner?.error?.message === "string") detail = inner.error.message.trim();
          else if (typeof inner?.message === "string") detail = inner.message.trim();
        } catch {
          // keep raw slice
        }
        const suffix = prov ? `${prov}: ${detail}` : detail;
        return (base && !base.toLowerCase().includes(detail.toLowerCase()) ? `${base} (${suffix})` : suffix).slice(0, 360);
      }
      if (base) return base.slice(0, 300);
    }
    if (typeof parsed.message === "string") return parsed.message.slice(0, 300);
  } catch {
    return text.slice(0, 300);
  }
  return text.slice(0, 300);
}

interface ValidBody {
  ok: true;
  body: ChatBody;
  stream: boolean;
  promptEstimate: number;
  skillMode: SkillMode;
  /** The client is carrying on a reply that was cut off inside a code block (the answer starts as code). */
  continueInFence: boolean;
  routerId?: string;
  userProviderId?: string;
  userModelId?: string;
  customProvider?: InlineUserProvider;
}

interface InvalidBody {
  ok: false;
  message: string;
}

function validateInlineProvider(value: unknown): { ok: true; provider: InlineUserProvider } | InvalidBody {
  if (!isObject(value)) return { ok: false, message: "customProvider must be an object." };
  const rawFormat = typeof value.apiFormat === "string" && value.apiFormat.trim() ? value.apiFormat.trim() : "openai";
  if (!ALLOWED_FORMATS.has(rawFormat as ApiFormat)) {
    return { ok: false, message: "Unsupported customProvider apiFormat." };
  }
  const apiFormat = rawFormat as ApiFormat;
  const rawBaseUrl = typeof value.baseUrl === "string" ? value.baseUrl.trim() : "";
  if (!rawBaseUrl) return { ok: false, message: "customProvider.baseUrl is required." };
  const baseCheck = validateProviderBaseUrl(rawBaseUrl, apiFormat as ProviderFormat);
  if (!baseCheck.ok) return { ok: false, message: baseCheck.message };

  const apiKey = typeof value.apiKey === "string" ? value.apiKey.trim().slice(0, 1000) : "";
  const { authHeader, authPrefix } = defaultAuthForFormat(apiFormat, value.authHeader, value.authPrefix);
  const name =
    typeof value.name === "string" && value.name.trim()
      ? value.name.trim().slice(0, 80)
      : "Custom provider";

  return {
    ok: true,
    provider: {
      name,
      baseUrl: baseCheck.url.toString().replace(/\/+$/, ""),
      apiFormat,
      apiKey,
      authHeader,
      authPrefix,
      extraHeaders: sanitizeExtraHeaders(value.extraHeaders),
    },
  };
}

export function validateChatRequest(value: unknown, maxTokensCap = MAX_TOKENS): ValidBody | InvalidBody {
  if (!isObject(value)) return { ok: false, message: "The request body must be a JSON object." };

  const routerId =
    typeof value.routerId === "string" && value.routerId.trim()
      ? value.routerId.trim().slice(0, 100)
      : undefined;
  const userProviderId =
    typeof value.userProviderId === "string" && value.userProviderId.trim()
      ? value.userProviderId.trim().slice(0, 100)
      : undefined;
  const userModelId =
    typeof value.userModelId === "string" && value.userModelId.trim()
      ? value.userModelId.trim().slice(0, 100)
      : undefined;

  let customProvider: InlineUserProvider | undefined;
  if (value.customProvider !== undefined) {
    const checked = validateInlineProvider(value.customProvider);
    if (!checked.ok) return checked;
    customProvider = checked.provider;
  }

  const rawModel = typeof value.model === "string" ? value.model.trim() : "";
  const model = rawModel || userModelId || routerId || "";
  if (!model || model.length > 160) return { ok: false, message: "Choose a valid model." };

  const messages = value.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    return { ok: false, message: "messages must be a non-empty array." };
  }
  if (messages.length > MAX_MESSAGES) return { ok: false, message: `Too many messages (limit ${MAX_MESSAGES}).` };

  let totalChars = 0;
  const clean: ChatBody["messages"] = [];
  for (const entry of messages) {
    if (!isObject(entry)) return { ok: false, message: "Each message must be an object." };
    const role = typeof entry.role === "string" ? entry.role : "";
    if (!ALLOWED_ROLES.has(role)) return { ok: false, message: "Invalid message role." };

    if (typeof entry.content === "string") {
      const charLimit = entry.content.includes("[OPENBENI_ELEMENT_EDIT]")
        ? MAX_ELEMENT_EDIT_MESSAGE_CHARS
        : MAX_MESSAGE_CHARS;
      if (entry.content.length > charLimit) return { ok: false, message: "A message is too long." };
      totalChars += entry.content.length;
      if (totalChars > MAX_TOTAL_CHARS) return { ok: false, message: "The conversation is too long." };
      clean.push({ role, content: entry.content });
    } else if (Array.isArray(entry.content)) {
      // Support multimodal OpenAI content parts (e.g. text + screenshot image_url)
      const parts: Array<Record<string, unknown>> = [];
      for (const part of entry.content) {
        if (!isObject(part)) continue;
        if (part.type === "text" && typeof part.text === "string") {
          if (part.text.length > MAX_MESSAGE_CHARS) return { ok: false, message: "A message is too long." };
          totalChars += part.text.length;
          if (totalChars > MAX_TOTAL_CHARS) return { ok: false, message: "The conversation is too long." };
          parts.push({ type: "text", text: part.text });
        } else if (part.type === "image_url" && isObject(part.image_url) && typeof part.image_url.url === "string") {
          // Allow bounded data URLs or https image URLs (max 6MB per image)
          if (part.image_url.url.length > 8_000_000) {
            return { ok: false, message: "An attached image is too large." };
          }
          parts.push({
            type: "image_url",
            image_url: {
              url: part.image_url.url,
              ...(typeof part.image_url.detail === "string" ? { detail: part.image_url.detail } : {}),
            },
          });
        }
      }
      if (parts.length === 0) return { ok: false, message: "Message content must be text or valid media parts." };
      clean.push({ role, content: parts as unknown as string });
    } else {
      return { ok: false, message: "Message content must be text." };
    }
  }

  const stream = value.stream === true;
  const maxTokens = typeof value.max_tokens === "number" && value.max_tokens > 0
    ? Math.min(Math.floor(value.max_tokens), maxTokensCap)
    : 4096;
  const body: ChatBody = {
    model,
    messages: clean,
    stream,
    max_tokens: maxTokens,
    temperature:
      typeof value.temperature === "number" ? Math.max(0, Math.min(2, value.temperature)) : 0.7,
    top_p: typeof value.top_p === "number" ? Math.max(0, Math.min(1, value.top_p)) : 1,
  };
  return {
    ok: true,
    body,
    stream,
    promptEstimate: estimateMessageTokens(clean),
    skillMode: normalizeSkillMode(value.skillMode),
    continueInFence: value.continueInFence === true,
    ...(routerId ? { routerId } : {}),
    ...(userProviderId ? { userProviderId } : {}),
    ...(userModelId ? { userModelId } : {}),
    ...(customProvider ? { customProvider } : {}),
  };
}

function quotaMessage(reason: "blocked" | "daily" | "monthly"): { message: string; code: string } {
  if (reason === "blocked") {
    return {
      message: "Your account is blocked. Please contact the administrator.",
      code: "account_blocked",
    };
  }
  return {
    message:
      reason === "daily"
        ? "You have reached today's usage limit. Please try again tomorrow or contact the administrator."
        : "You have reached this month's usage limit. Please contact the administrator.",
    code: reason === "daily" ? "quota_daily" : "quota_monthly",
  };
}

interface ByokTarget {
  provider: ProviderRow;
  apiKey: string;
  upstreamModelId: string;
  modelDisplayName: string;
  userProviderId: string | null;
}

/**
 * Converts a completed NormalizedJson response (e.g. from a Mode B read_skill tool loop)
 * into an OpenAI-compatible SSE stream when the caller requested `stream: true`.
 */
function normalizedJsonToSse(normalized: NormalizedJson): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const content = normalized.choices[0]?.message?.content ?? "";
  const finishReason = normalized.choices[0]?.finish_reason ?? "stop";
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (content) {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`),
        );
      }
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            choices: [{ delta: {}, finish_reason: finishReason }],
            ...(normalized.usage ? { usage: normalized.usage } : {}),
          })}\n\n`,
        ),
      );
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
}

function makeDirectClassifierCaller(
  provider: ProviderRow,
  apiKey: string,
  sink?: AuxiliaryCall[],
): ClassifierCaller {
  return async ({ systemPrompt, transcript, model, timeoutMs }) => {
    const req = buildUpstreamRequest(
      provider,
      apiKey,
      {
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: transcript },
        ],
        temperature: 0,
        max_tokens: 64,
      },
      false,
    );
    const res = await safeFetch(new URL(req.url), req.init, { timeoutMs });
    if (!res.ok) throw new Error(`classifier_http_${res.status}`);
    const json = await res.json();
    const normalized = normalizeJson(provider.api_format, json, { baseUrl: provider.base_url });
    // The classifier is a real upstream call paid for by the site, so its
    // tokens are billed with the request that triggered it.
    sink?.push({ providerId: provider.id, upstreamId: model, usage: normalized.usageDetail ?? emptyUsage() });
    return normalized.choices[0]?.message.content ?? "";
  };
}

/**
 * Execute a chat completion against a user-added (BYOK) provider.
 *
 * BYOK calls use the user's own upstream endpoint and API key, so they NEVER
 * deduct website credits and NEVER consume site daily/monthly token quotas.
 */
async function executeByokChat(
  request: Request,
  env: ChatEnv,
  userId: string,
  valid: ValidBody,
  target: ByokTarget,
  ctx: HandlerContext = {},
): Promise<Response> {
  // Re-validate the provider base URL on every call: saved rows may have been
  // edited after the save-time check (raw PostgREST writes, legacy rows).
  const baseCheck = validateProviderBaseUrl(
    String(target.provider.base_url ?? ""),
    (target.provider.api_format ?? "openai") as ProviderFormat,
  );
  if (!baseCheck.ok) {
    return jsonError(request, env, 400, `Your custom provider URL is not allowed: ${baseCheck.message}`, "provider_url_blocked");
  }
  const started = Date.now();
  const skillReader = createRuntimeSkillReader({ env, requestUrl: request.url });
  const hasDedicatedClassifier = Boolean(env.SKILL_CLASSIFIER_BASE_URL && env.SKILL_CLASSIFIER_API_KEY);
  const skillCtx = await resolveSkillExecution({
    messages: valid.body.messages,
    skillMode: valid.skillMode,
    env,
    requestUrl: request.url,
    providerFormat: target.provider.api_format,
    model: target.upstreamModelId,
    reader: skillReader,
    fallbackClassifierCredentials: {
      baseUrl: target.provider.base_url,
      apiKey: target.apiKey,
      apiFormat: target.provider.api_format,
      model: target.upstreamModelId,
      authHeader: target.provider.auth_header,
      authPrefix: target.provider.auth_prefix,
      extraHeaders: target.provider.extra_headers,
    },
    ...(hasDedicatedClassifier
      ? {}
      : { callClassifier: makeDirectClassifierCaller(target.provider, target.apiKey) }),
  });

  const baseRecord = {
    user_id: userId,
    provider_id: null,
    model_id: null,
    user_provider_id: target.userProviderId,
    model_name: target.modelDisplayName,
    provider_name: target.provider.name,
    prompt_tokens: valid.promptEstimate,
    billing_source: "byok" as const,
    credits_charged: 0,
  };

  // Mode B (optional `read_skill` tool loop) with automatic fallback to Mode A
  if (skillCtx.selection.mode === "tool" && skillCtx.readSkillTool) {
    const modeB = await tryExecuteSkillModeB({
      provider: target.provider,
      apiKey: target.apiKey,
      baseBody: { ...valid.body, model: target.upstreamModelId },
      resolved: skillCtx,
      reader: skillReader,
      fetcher: (url, init) => safeFetch(new URL(String(url)), init ?? {}, { timeoutMs: 45_000 }),
    });
    if (modeB.usedMode === "tool" && modeB.normalized) {
      const text = modeB.normalized.choices[0]?.message.content ?? "";
      await recordUsage(env, {
        ...baseRecord,
        prompt_tokens: modeB.normalized.usage?.prompt_tokens ?? valid.promptEstimate,
        completion_tokens: modeB.normalized.usage?.completion_tokens ?? estimateTokens(text),
        status: text ? "ok" : "empty",
        latency_ms: Date.now() - started,
      });
      const billingHeaders = {
        "X-Billing-Source": "byok",
        "X-Credits-Charged": "0",
        ...skillResponseHeaders(skillCtx, "tool"),
      };
      if (valid.stream) {
        return new Response(normalizedJsonToSse(modeB.normalized), {
          status: 200,
          headers: apiHeaders(request, env, {
            ...billingHeaders,
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
          }),
        });
      }
      return new Response(JSON.stringify(modeB.normalized), {
        status: 200,
        headers: apiHeaders(request, env, {
          ...billingHeaders,
          "Content-Type": "application/json; charset=utf-8",
        }),
      });
    }
  }

  // Mode A (default direct system-prompt injection, and automatic fallback from Mode B)
  const effectiveMessages = injectSkillSystemPrompt(valid.body.messages, skillCtx.modeASystemPrompt, {
    intent: skillCtx.needsPreview ? "build" : "chat",
    agentMode: false, // BYOK never claims the Harnex identity (rule 4.4)
  });
  const effectiveBody = { ...valid.body, messages: effectiveMessages };

  let upstreamReq: { url: string; init: RequestInit };
  try {
    upstreamReq = buildUpstreamRequest(
      target.provider,
      target.apiKey,
      { ...effectiveBody, model: target.upstreamModelId },
      valid.stream,
    );
  } catch {
    return jsonError(request, env, 400, "The custom provider configuration is invalid.");
  }

  let upstream: Response;
  try {
    upstream = await safeFetch(new URL(upstreamReq.url), upstreamReq.init, { timeoutMs: 45_000 });
  } catch {
    runInBackground(ctx, recordUsage(env, {
      ...baseRecord,
      completion_tokens: 0,
      status: "error",
      latency_ms: Date.now() - started,
    }));
    return jsonError(request, env, 502, "Could not reach your custom provider. Please retry.", "provider_unreachable");
  }

  if (!upstream.ok && (upstream.status === 400 || upstream.status === 422) && typeof upstreamReq.init.body === "string") {
    const errPreview = await upstream.clone().text().catch(() => "");
    const rejectParams =
      /stream_options|extra_forbidden|unrecognized|unknown field|additional properties|top_p.*temperature|temperature.*top_p/i.test(
        errPreview,
      );
    const rejectSystemRole =
      /developer instruction is not enabled|system (?:role|instruction|message)s? (?:is|are) not (?:supported|enabled|allowed)/i.test(
        errPreview,
      );
    if (rejectParams || rejectSystemRole) {
      try {
        const parsedBody = JSON.parse(upstreamReq.init.body) as Record<string, unknown>;
        let changed = false;
        if (rejectParams) {
          if ("stream_options" in parsedBody) {
            delete parsedBody.stream_options;
            changed = true;
          }
          if ("top_p" in parsedBody && /top_p/i.test(errPreview)) {
            delete parsedBody.top_p;
            changed = true;
          }
        }
        if (rejectSystemRole && Array.isArray(parsedBody.messages)) {
          const sysTexts: string[] = [];
          const rest: Array<Record<string, unknown>> = [];
          for (const m of parsedBody.messages as Array<Record<string, unknown>>) {
            if (m && (m.role === "system" || m.role === "developer") && typeof m.content === "string") {
              if (m.content.trim()) sysTexts.push(m.content.trim());
            } else if (m) {
              rest.push({ ...m });
            }
          }
          if (sysTexts.length > 0 && rest.length > 0) {
            const idx = Math.max(0, rest.findIndex((m) => m.role === "user"));
            const targetMsg = rest[idx]!;
            if (typeof targetMsg.content === "string") {
              rest[idx] = { ...targetMsg, content: `${sysTexts.join("\n\n")}\n\n${targetMsg.content}` };
              parsedBody.messages = rest;
              changed = true;
            }
          }
          if ("stream_options" in parsedBody) delete parsedBody.stream_options;
        }
        if (changed) {
          await upstream.body?.cancel().catch(() => undefined);
          upstream = await safeFetch(
            new URL(upstreamReq.url),
            { ...upstreamReq.init, body: JSON.stringify(parsedBody) },
            { timeoutMs: 45_000 },
          );
        }
      } catch {
        // Fall through to normal error handling below.
      }
    }
  }

  if (!upstream.ok) {
    const errText = await upstream.text().catch(() => "");
    const message = extractUpstreamError(errText) || `Upstream returned HTTP ${upstream.status}.`;
    runInBackground(ctx, recordUsage(env, {
      ...baseRecord,
      completion_tokens: 0,
      status: upstream.status >= 500 ? "error" : "rejected",
      latency_ms: Date.now() - started,
    }));
    return jsonError(request, env, upstream.status, message, "provider_error");
  }

  const contentType = upstream.headers.get("content-type") ?? "";
  const billingHeaders = {
    "X-Billing-Source": "byok",
    "X-Credits-Charged": "0",
    ...skillResponseHeaders(skillCtx, "direct"),
  };

  if (valid.stream && contentType.includes("event-stream") && upstream.body) {
    const stream = pipeNormalizedStream(target.provider.api_format, upstream.body, async (stats) => {
      await recordUsage(env, {
        ...baseRecord,
        prompt_tokens: stats.promptTokens ?? valid.promptEstimate,
        completion_tokens: stats.completionTokens ?? estimateTokensFromLength(stats.textChars),
        status: stats.streamError ? "error" : stats.interrupted ? "interrupted" : "ok",
        latency_ms: Date.now() - started,
      });
    }, undefined, { buildMode: skillCtx.needsPreview, startInFence: valid.continueInFence });
    return new Response(stream, {
      status: 200,
      headers: apiHeaders(request, env, {
        ...billingHeaders,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      }),
    });
  }

  const payload = await upstream.json().catch(() => null);
  const normalized = normalizeJson(target.provider.api_format, payload);
  const text = normalized.choices[0]?.message.content ?? "";
  await recordUsage(env, {
    ...baseRecord,
    prompt_tokens: normalized.usage?.prompt_tokens ?? valid.promptEstimate,
    completion_tokens: normalized.usage?.completion_tokens ?? estimateTokens(text),
    status: text ? "ok" : "empty",
    latency_ms: Date.now() - started,
  });

  // B3: strip planning/reasoning prose from the non-streamed reply too.
  if (normalized.choices[0]?.message) {
    normalized.choices[0].message.content = filterChatText(text, { buildMode: skillCtx.needsPreview });
  }
  return new Response(JSON.stringify(normalized), {
    status: 200,
    headers: apiHeaders(request, env, {
      ...billingHeaders,
      "Content-Type": "application/json; charset=utf-8",
    }),
  });
}


async function decryptUserProviderKey(
  env: ChatEnv,
  ciphertext: string | null,
): Promise<{ ok: true; apiKey: string } | { ok: false }> {
  if (!ciphertext) return { ok: true, apiKey: "" };
  try {
    const apiKey = await decryptSecret(env.MASTER_ENCRYPTION_KEY ?? "", ciphertext);
    return { ok: true, apiKey };
  } catch {
    return { ok: false };
  }
}

async function executeRouterChat(
  request: Request,
  env: ChatEnv,
  profile: ProfileRow,
  valid: ValidBody,
  routerId: string,
  ctx: HandlerContext = {},
): Promise<Response> {
  const requestId = newBillingRequestId();
  const resolved = await resolveRouterForChat(env, routerId, profile.id);
  if (!resolved) {
    return jsonError(request, env, 404, "This router is not available.", "router_unavailable");
  }
  if (resolved.members.length === 0) {
    return jsonError(
      request,
      env,
      503,
      "No active free models are available in this router.",
      "router_empty",
    );
  }

  const billingSource: BillingSource = resolved.billingSource;
  let routerSettings: AppSettingsRow | null = null;

  // Enforce the exact same credit and usage-limit rules as regular models.
  if (billingSource === "site") {
    routerSettings = await getSettings(env).catch((): AppSettingsRow => ({
      id: true,
      signup_open: true,
      default_daily_token_limit: null,
      default_monthly_token_limit: null,
      updated_at: new Date().toISOString(),
    }));
    if (typeof profile.credits === "number" && profile.credits <= 0) {
      return creditsExhaustedResponse(request, env, profile.credits);
    }
    let quota: Awaited<ReturnType<typeof checkQuota>>;
    try {
      quota = await checkQuota(env, profile, routerSettings);
    } catch (error) {
      // A configured token limit cannot be enforced without usage totals.
      if (error instanceof UsageUnavailableError) return usageUnavailableResponse(request, env);
      throw error;
    }
    if (!quota.allowed && quota.reason) {
      const info = quotaMessage(quota.reason);
      return jsonError(request, env, quota.reason === "blocked" ? 403 : 429, info.message, info.code);
    }
  }

  const started = Date.now();
  const skillReader = createRuntimeSkillReader({ env, requestUrl: request.url });
  const firstMember = resolved.members[0];
  // Extra upstream calls (the skill classifier) are billed with the request.
  const routerClassifier = createClassifierAccounting();
  const routerAuxiliary = routerClassifier.calls;
  let routerClassifierCaller: ClassifierCaller | undefined;
  // The classifier may run on another model of the first site member's
  // provider; that model needs its own registry row to be billed.
  const routerClassifierModel = env.SKILL_CLASSIFIER_MODEL || firstMember?.upstreamId || "";
  let routerClassifierTarget: { providerId: string; upstreamId: string } | null = null;
  if (!(env.SKILL_CLASSIFIER_BASE_URL && env.SKILL_CLASSIFIER_API_KEY) && firstMember) {
    if (firstMember.billingSource === "site" && firstMember.providerRow) {
      const p = firstMember.providerRow;
      if (routerClassifierModel) {
        routerClassifierTarget = { providerId: p.id, upstreamId: routerClassifierModel };
      }
      routerClassifierCaller = async ({ systemPrompt, transcript, model }) => {
        const keys = await listProviderKeys(env, p.id).catch(() => []);
        const outcome = await callWithRotation(env, p, keys, (apiKey) =>
          Promise.resolve(
            buildUpstreamRequest(
              p,
              apiKey,
              {
                model: routerClassifierModel || model,
                messages: [
                  { role: "system", content: systemPrompt },
                  { role: "user", content: transcript },
                ],
                temperature: 0,
                max_tokens: CLASSIFIER_MAX_OUTPUT_TOKENS,
              },
              false,
            ),
          ),
          undefined,
          { ctx },
        );
        if (!outcome.response) throw new Error("router_classifier_failed");
        const json = await outcome.response.json();
        const normalized = normalizeJson(p.api_format, json, { baseUrl: p.base_url });
        routerClassifier.record(
          p.id,
          routerClassifierModel || model,
          normalized.usageDetail ?? emptyUsage(),
          systemPrompt.length + transcript.length,
          CLASSIFIER_MAX_OUTPUT_TOKENS,
        );
        return normalized.choices[0]?.message.content ?? "";
      };
    } else if (firstMember.billingSource === "byok" && firstMember.userProviderRow) {
      const p = userProviderToProviderRow(firstMember.userProviderRow);
      const dec = await decryptUserProviderKey(env, firstMember.userProviderRow.api_key_ciphertext);
      if (dec.ok) {
        routerClassifierCaller = makeDirectClassifierCaller(p, dec.apiKey);
      }
    }
  }

  const skillCtx = await resolveSkillExecution({
    messages: valid.body.messages,
    skillMode: valid.skillMode,
    env,
    requestUrl: request.url,
    providerFormat:
      firstMember?.providerRow?.api_format ??
      firstMember?.userProviderRow?.api_format ??
      "openai",
    model: firstMember?.upstreamId ?? valid.body.model,
    reader: skillReader,
    callClassifier: routerClassifierCaller,
    // Only the built-in transport (dedicated SKILL_CLASSIFIER_* endpoint) needs
    // the hook; the caller above records its own usage.
    ...(routerClassifierCaller
      ? {}
      : {
          onClassifierCall: (call: ClassifierCall) =>
            routerClassifier.record(
              DEDICATED_CLASSIFIER_PROVIDER,
              call.model,
              call.usage ?? emptyUsage(),
              call.inputChars,
              call.maxOutputTokens,
            ),
        }),
  });
  const effectiveMessages = injectSkillSystemPrompt(valid.body.messages, skillCtx.modeASystemPrompt, {
    intent: skillCtx.needsPreview ? "build" : "chat",
    // Rule 4.4: only a router with agent_mode = true gets the Harnex identity.
    agentMode: resolved.router.agent_mode === true,
  });
  const effectiveBody = { ...valid.body, messages: effectiveMessages };
  const previewHeaders = skillResponseHeaders(skillCtx, "direct");
  // ---- Dynamic billing: every site member must have its own price ---------
  // A router alias has no price of its own: the reservation asks for the worst
  // member's safe maximum, the balance must cover the realistic cost of the
  // most expensive member, and settlement uses the price of the member that
  // answered.
  const siteMembers = resolved.members.filter((member) => member.billingSource === "site" && member.providerRow);
  let routerBilling: BillingContext | null = null;
  let routerHold: { credits: Decimal; costUsd: Decimal } | null = null;
  let routerWorstCase: { credits: Decimal; costUsd: Decimal } = { credits: Decimal.zero(), costUsd: Decimal.zero() };
  let routerHoldCapped = false;
  let routerInputEstimate = 0;
  const memberPricing = new Map<string, ModelPricing>();
  let routerReservation: CreditReservationHandle | null = null;

  if (shouldChargeCredits(billingSource) && routerSettings) {
    if (siteMembers.length === 0) {
      return jsonError(request, env, 503, "This router has no billable model.", "router_empty");
    }
    try {
      const classifierTarget =
        routerClassifierTarget &&
        !siteMembers.some(
          (member) =>
            member.providerId === routerClassifierTarget!.providerId &&
            member.upstreamId === routerClassifierTarget!.upstreamId,
        )
          ? [routerClassifierTarget]
          : [];
      routerBilling = await loadBillingContext(
        env,
        [
          ...siteMembers.map((member) => ({
            providerId: member.providerId,
            upstreamId: member.upstreamId,
            modelId: member.modelId,
          })),
          ...classifierTarget,
        ],
        routerSettings,
      );
      const routerChatInputEstimate = estimateRequestInputTokens(
        effectiveMessages,
        skillCtx.readSkillTool,
        routerBilling.settings,
      );
      const routerClassifierInputEstimate = conservativeTokenEstimate(
        routerClassifier.inputChars,
        routerBilling.settings.estimateCharsPerToken,
      );
      routerInputEstimate = routerChatInputEstimate + routerClassifierInputEstimate;
      // A classifier on another model is held at that model's own price.
      const routerClassifierPricing = routerClassifierTarget
        ? routerBilling.pricing.get(pricingKey(routerClassifierTarget.providerId, routerClassifierTarget.upstreamId))
        : undefined;
      // Priced at its own model's price the classifier also follows that
      // provider's policy; without a price it is only an estimate at the
      // member's own price and policy.
      const routerClassifierPolicy = routerClassifierTarget
        ? policyFor(routerBilling, routerClassifierTarget.providerId)
        : null;
      let worst = Decimal.zero();
      let worstCost = Decimal.zero();
      let expected = Decimal.zero();
      let expectedCost = Decimal.zero();
      const maxOutputTokens = valid.body.max_tokens ?? 0;
      for (const member of siteMembers) {
        const pricing = requirePricing(routerBilling, {
          providerId: member.providerId,
          upstreamId: member.upstreamId,
          modelId: member.modelId,
        });
        memberPricing.set(member.memberId, pricing);
        const memberPolicy = policyFor(routerBilling, member.providerId);
        const chatWorst = estimateReservationHold(pricing, routerBilling.settings, memberPolicy, {
          inputTokens: routerChatInputEstimate,
          maxOutputTokens,
        });
        const chatExpected = estimateReservationHold(pricing, routerBilling.settings, memberPolicy, {
          inputTokens: routerChatInputEstimate,
          maxOutputTokens: expectedOutputTokens(routerChatInputEstimate, maxOutputTokens),
        });
        const classifierHold = estimateReservationHold(
          routerClassifierPricing ?? pricing,
          routerBilling.settings,
          routerClassifierPricing ? routerClassifierPolicy : memberPolicy,
          { inputTokens: routerClassifierInputEstimate, maxOutputTokens: routerClassifier.outputTokens },
        );
        const credits = chatWorst.credits.add(classifierHold.credits);
        if (credits.gt(worst)) {
          worst = credits;
          worstCost = chatWorst.costUsd.add(classifierHold.costUsd);
        }
        const expectedCredits = chatExpected.credits.add(classifierHold.credits);
        if (expectedCredits.gt(expected)) {
          expected = expectedCredits;
          expectedCost = chatExpected.costUsd.add(classifierHold.costUsd);
        }
      }
      routerHold = { credits: expected, costUsd: expectedCost };
      routerWorstCase = { credits: worst, costUsd: worstCost };
    } catch (error) {
      if (error instanceof PricingUnavailableError) return pricingUnavailableResponse(request, env, error);
      return billingUnavailableResponse(request, env);
    }

    // The reservation asks for the worst member's safe maximum, but the request
    // is refused only when the balance cannot cover the realistic cost of any
    // member. A failover to a premium member can therefore never charge more
    // than the balance the user actually has.
    let res: CreditReservationHandle;
    try {
      res = await reserveUserCredits(
        env,
        profile.id,
        routerWorstCase.credits,
        routerHold.credits,
        profile.credits,
        requestId,
      );
    } catch (error) {
      if (error instanceof CreditEngineUnavailableError) return billingUnavailableResponse(request, env);
      throw error;
    }
    if (!res.ok) {
      return creditsExhaustedResponse(
        request,
        env,
        res.availableBalance,
        routerHold.credits.toNumber(),
        res.balance,
      );
    }
    routerReservation = res;
    routerHoldCapped = res.reservedAmount + 1e-9 < routerWorstCase.credits.toNumber();
  }

  const billableFor = (member: ResolvedRouterMember): BillableRequest | null => {
    if (!routerReservation || !routerBilling || !routerHold) return null;
    const pricing = memberPricing.get(member.memberId);
    if (!pricing) return null;
    return {
      userId: profile.id,
      reservation: routerReservation,
      holdCapped: routerHoldCapped,
      pricing,
      context: routerBilling,
      providerPolicy: policyFor(routerBilling, member.providerId),
      providerId: member.providerId,
      providerName: member.providerName,
      modelId: member.modelId,
      modelName: member.displayName,
      requestId,
      hold: routerHold,
      inputEstimateTokens: routerInputEstimate,
      startedAt: started,
    };
  };

  /**
   * Settles the request against the member that answered. A member without a
   * site price (the user's own key) is never charged: the hold is returned.
   */
  const settleRouterOutcome = async (
    member: ResolvedRouterMember,
    outcome: RequestOutcome,
  ): Promise<SettlementSummary | null> => {
    const billable = billableFor(member);
    if (billable) {
      return settleBillableRequest(env, ctx, billable, { ...outcome, auxiliary: [...routerAuxiliary, ...(outcome.auxiliary ?? [])] });
    }
    if (routerReservation) {
      const balance = await releaseCreditReservation(env, routerReservation);
      if (balance === null) runInBackground(ctx, retryReleaseInBackground(env, routerReservation));
    }
    await recordUsage(env, {
      user_id: profile.id,
      provider_id: null,
      model_id: null,
      model_name: member.displayName,
      provider_name: member.providerName,
      prompt_tokens: valid.promptEstimate,
      completion_tokens: 0,
      status: outcome.status,
      latency_ms: Date.now() - started,
      billing_source: "byok",
      credits_charged: "0.000000",
      request_id: requestId,
      usage_source: "none",
      settlement_status: "not_billed",
    });
    return null;
  };

  type SuccessPayload = {
    response: Response;
    member: ResolvedRouterMember;
    apiFormat: ApiFormat;
  };

  const candidates = resolved.members.map((m) => ({ ...m, id: m.memberId }));
  const providerKeysCache = new Map<string, Awaited<ReturnType<typeof listProviderKeys>>>();

  // What the upstream will really be sent: the client's messages plus the skill prompt injected below.
  const routerPromptTokens = valid.promptEstimate + Math.ceil(skillCtx.modeASystemPrompt.length / 3.2);

  const failover = await executeWithRouterFailover<typeof candidates[number], SuccessPayload>({
    routerId: resolved.router.id,
    members: candidates,
    scheduler: serverRouterScheduler,
    maxAttempts: ROUTER_MAX_FAILOVER_ATTEMPTS,
    execute: async (member, { markStreamStarted }) => {
      const attemptTimeoutMs = routerAttemptTimeoutMs(routerPromptTokens, Date.now() - started);
      if (attemptTimeoutMs === 0) {
        return { ok: false, error: { status: 504, message: "Upstream model timed out.", timeout: true } };
      }
      if (member.billingSource === "site" && member.providerRow) {
        const provider = member.providerRow;
        let keys = providerKeysCache.get(provider.id);
        if (!keys) {
          keys = await listProviderKeys(env, provider.id).catch(() => []);
          providerKeysCache.set(provider.id, keys);
        }
        const build = (apiKey: string) =>
          Promise.resolve(
            buildUpstreamRequest(
              provider,
              apiKey,
              { ...effectiveBody, model: member.upstreamId },
              valid.stream,
            ),
          );
        const outcome = await callWithRotation(env, provider, keys, build, (line) => {
          console.warn(`[server-chat:router] ${line}`);
        }, { timeoutMs: attemptTimeoutMs, ctx });
        if (!outcome.response) {
          const failure = outcome.failure ?? { status: 503, message: "Upstream model unavailable." };
          return {
            ok: false,
            error: {
              status: failure.status,
              message: failure.message,
              timeout: failure.status === 504,
            },
          };
        }
        markStreamStarted();
        return {
          ok: true,
          value: { response: outcome.response, member, apiFormat: provider.api_format },
        };
      }

      if (member.billingSource === "byok" && member.userProviderRow) {
        const providerRow = userProviderToProviderRow(member.userProviderRow);
        const decrypted = await decryptUserProviderKey(env, member.userProviderRow.api_key_ciphertext);
        if (!decrypted.ok) {
          return {
            ok: false,
            error: { status: 503, message: "Could not read provider credentials." },
          };
        }
        const upstreamReq = buildUpstreamRequest(
          providerRow,
          decrypted.apiKey,
          { ...effectiveBody, model: member.upstreamId },
          valid.stream,
        );
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), attemptTimeoutMs);
        try {
          const resp = await safeFetch(
            new URL(upstreamReq.url),
            {
              ...upstreamReq.init,
              signal: controller.signal,
            },
            { timeoutMs: attemptTimeoutMs },
          );
          clearTimeout(timer);
          if (!resp.ok) {
            const text = await resp.text().catch(() => "");
            return {
              ok: false,
              error: {
                status: resp.status,
                message: extractUpstreamError(text) || `HTTP ${resp.status}`,
              },
            };
          }
          markStreamStarted();
          return {
            ok: true,
            value: { response: resp, member, apiFormat: providerRow.api_format },
          };
        } catch (err) {
          clearTimeout(timer);
          const timedOut = err instanceof Error && err.name === "AbortError";
          return {
            ok: false,
            error: {
              status: timedOut ? 504 : 502,
              message: timedOut ? "Upstream model timed out." : "Upstream model unreachable.",
              timeout: timedOut,
              network: !timedOut,
            },
          };
        }
      }

      return {
        ok: false,
        error: { status: 503, message: "Router member is misconfigured." },
      };
    },
  });

  const isPublicAdminRouter = resolved.router.owner_user_id === null;

  if (!failover.ok || !failover.value) {
    // No member answered: nothing was consumed, so the hold is released in the
    // background (the request fails immediately).
    const fallbackMember = siteMembers[0] ?? firstMember;
    if (fallbackMember) {
      runInBackground(ctx, settleRouterOutcome(fallbackMember, {
        reported: emptyUsage(),
        outputChars: 0,
        interrupted: false,
        streamError: null,
        upstreamResponded: false,
        status: (failover.status ?? 502) >= 500 ? "error" : "rejected",
      }));
    }
    runInBackground(ctx, logAdminAudit(env, {
      scope: "router.failover_exhausted",
      level: "error",
      routerId: resolved.router.id,
      userId: profile.id,
      message: failover.error ?? "All router attempts failed.",
      metadata: {
        billingSource,
        attempts: (failover.attempts ?? []).map((attempt) => ({
          n: attempt.attempt,
          status: attempt.status ?? null,
          error: (attempt.error ?? "").slice(0, 200),
        })),
      },
    }));
    const exhaustedStatus = failover.status ?? 503;
    return jsonError(
      request,
      env,
      exhaustedStatus,
      "سرور یا مدل در حال حاضر شلوغ است. لطفاً چند دقیقه دیگر مجدداً تلاش کنید.",
      isPublicAdminRouter ? "model_unavailable" : "router_failover_exhausted",
      // Every member is cooling down; give clients a concrete back-off hint
      // (the shortest member cooldown is the 60s rate-limit window).
      exhaustedStatus === 429 || exhaustedStatus === 503 ? { "Retry-After": "60" } : undefined,
    );
  }

  const { response: upstream, member, apiFormat } = failover.value;
  const contentType = upstream.headers.get("content-type") ?? "";
  // Admin public routers present as native OpenHarnex models: never expose
  // router metadata or underlying provider/model names in response headers.
  const routerHeaders: Record<string, string> = isPublicAdminRouter
    ? {}
    : {
        "X-Router-Id": resolved.router.id,
        "X-Router-Model": member.displayName,
        "X-Router-Attempts": String(failover.attempts.length),
      };

  if (valid.stream && contentType.includes("event-stream") && upstream.body) {
    const stream = pipeNormalizedStream(
      apiFormat,
      upstream.body,
      async (stats) => {
        const summary = await settleRouterOutcome(member, {
          reported: stats.usage ?? emptyUsage(),
          outputChars: stats.textChars,
          interrupted: Boolean(stats.interrupted),
          streamError: stats.streamError ?? null,
          upstreamResponded: true,
          status: stats.streamError ? "error" : stats.interrupted ? "interrupted" : "ok",
        });
        return {
          charged: summary ? summary.charged.toNumber() : 0,
          balance: summary && summary.balance ? summary.balance.toNumber() : null,
          billingSource,
          usageSource: summary?.usageSource ?? "none",
          settlementStatus: summary?.settlementStatus ?? "not_billed",
        };
      },
      { baseUrl: member.providerRow?.base_url ?? member.userProviderRow?.base_url ?? null },
      { buildMode: skillCtx.needsPreview, startInFence: valid.continueInFence },
    );
    return new Response(stream, {
      status: 200,
      headers: apiHeaders(request, env, {
        "X-Billing-Source": billingSource,
        "X-Credits-Charged": shouldChargeCredits(billingSource) ? "pending" : "0",
        ...routerHeaders,
        ...previewHeaders,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      }),
    });
  }

  const payload = await upstream.json().catch(() => null);
  const normalized = normalizeJson(apiFormat, payload, {
    baseUrl: member.providerRow?.base_url ?? member.userProviderRow?.base_url ?? null,
  });
  const text = normalized.choices[0]?.message.content ?? "";
  const summary = await settleRouterOutcome(member, {
    reported: normalized.usageDetail ?? emptyUsage(),
    outputChars: text.length,
    interrupted: false,
    streamError: null,
    upstreamResponded: true,
    status: text ? "ok" : "empty",
  });
  const charged = summary ? summary.charged.toNumber() : 0;
  const remainingBalance = summary && summary.balance ? summary.balance.toNumber() : null;

  // B3: strip planning/reasoning prose from the non-streamed reply too.
  if (normalized.choices[0]?.message) {
    normalized.choices[0].message.content = filterChatText(text, { buildMode: skillCtx.needsPreview });
  }
  const responsePayload = {
    ...(isPublicAdminRouter ? { ...normalized, model: resolved.router.name } : normalized),
    // The UI renders the exact charge under the message from this value.
    billing: {
      charged,
      balance: remainingBalance,
      source: billingSource,
      usageSource: summary?.usageSource ?? "none",
      settlementStatus: summary?.settlementStatus ?? "not_billed",
    },
  };

  return new Response(JSON.stringify(responsePayload), {
    status: 200,
    headers: apiHeaders(request, env, {
      ...(summary
        ? billingHeaders(summary)
        : { "X-Billing-Source": billingSource, "X-Credits-Charged": "0" }),
      ...routerHeaders,
      ...previewHeaders,
      "Content-Type": "application/json; charset=utf-8",
    }),
  });
}

export async function handleServerChat(
  request: Request,
  env: ChatEnv = {},
  ctx: HandlerContext = {},
): Promise<Response> {
  if (request.method === "OPTIONS") {
    if (rejectedOrigin(request, env)) return jsonError(request, env, 403, "Origin not allowed.");
    return new Response(null, { status: 204, headers: apiHeaders(request, env) });
  }
  if (rejectedOrigin(request, env)) return jsonError(request, env, 403, "Origin not allowed.");
  if (request.method !== "POST") return jsonError(request, env, 405, "Method not allowed.");
  const requestId = newBillingRequestId();

  const limited = await enforceRateLimit(
    request,
    env,
    "server-chat",
    clientIp(request, env),
    30,
    60_000,
    "Too many requests. Please wait a moment.",
  );
  if (limited) return limited;

  // Two ways in: a browser session (Supabase Auth JWT) or a personal API token
  // (`Authorization: Bearer oh_…`). `resolveApiTokenAuth` returns `none` when no
  // token is presented, so session traffic is unaffected; a presented token is
  // either verified or refused — it is never silently downgraded to anonymous.
  const tokenAuth = await resolveApiTokenAuth(request, env, ctx);
  if (tokenAuth.status === "rejected") return tokenAuth.response;
  const auth: AuthContext | null =
    tokenAuth.status === "ok" ? tokenAuth.context : await resolveAuth(request, env, ctx);
  if (!auth) return jsonError(request, env, 401, "Sign in to use this model.");
  if (auth.profile.status !== "active") {
    const info = quotaMessage("blocked");
    return jsonError(request, env, 403, info.message, info.code);
  }

  const userLimited = await enforceRateLimit(
    request,
    env,
    "server-chat-user",
    auth.profile.id,
    60,
    60_000,
    "Too many requests. Please wait a moment.",
  );
  if (userLimited) return userLimited;

  const parsed = await readJsonBody(request);
  if (!parsed.ok) {
    return jsonError(request, env, parsed.reason === "too-large" ? 413 : 400, "Invalid request body.");
  }
  const valid = validateChatRequest(parsed.value);
  if (!valid.ok) return jsonError(request, env, 400, valid.message);

  // -------------------------------------------------------------------------
  // Path 0: Free Model Router (Round-robin + 3-attempt pre-stream failover)
  // -------------------------------------------------------------------------
  if (valid.routerId) {
    return executeRouterChat(request, env, auth.profile, valid, valid.routerId, ctx);
  }

  // -------------------------------------------------------------------------
  // Path 1: Inline user-supplied BYOK provider — 0 credits deducted
  //
  // The inline provider may describe WHERE to send the request, but never which
  // secret to use: a key supplied in the request body is rejected. Keys must
  // live in the user's encrypted vault (`/api/user-providers`, AES-GCM at rest)
  // so they can be rotated, audited and revoked, and so a logged request/body
  // never contains a live credential.
  // -------------------------------------------------------------------------
  if (valid.customProvider) {
    const cp = valid.customProvider;
    if (cp.apiKey) {
      return jsonError(
        request,
        env,
        400,
        "Inline API keys are not accepted. Save the provider in your account so the key is stored in the encrypted vault, then send userProviderId/userModelId.",
        "byok_requires_vault",
      );
    }
    if (!valid.userProviderId && !valid.userModelId) {
      return jsonError(
        request,
        env,
        400,
        "Add the provider to your account first so its key can be stored in the encrypted vault.",
        "byok_requires_vault",
      );
    }
    const now = new Date().toISOString();
    const providerRow: ProviderRow = {
      id: "custom-byok",
      name: cp.name,
      base_url: cp.baseUrl,
      api_format: cp.apiFormat,
      auth_header: cp.authHeader,
      auth_prefix: cp.authPrefix,
      extra_headers: cp.extraHeaders,
      icon: null,
      color: null,
      notes: null,
      enabled: true,
      created_at: now,
      updated_at: now,
    };
    return executeByokChat(request, env, auth.profile.id, valid, {
      provider: providerRow,
      apiKey: cp.apiKey,
      upstreamModelId: valid.body.model,
      modelDisplayName: valid.body.model,
      userProviderId: null,
    }, ctx);
  }

  // -------------------------------------------------------------------------
  // Path 2: Explicit saved user-owned provider / model — 0 credits deducted
  // -------------------------------------------------------------------------
  if (valid.userProviderId || valid.userModelId) {
    let resolvedProvider = null;
    let upstreamModelId = valid.body.model;
    let modelDisplayName = valid.body.model;

    if (valid.userModelId) {
      const match = await getUserModelWithProvider(env, auth.profile.id, valid.userModelId);
      if (!match || (valid.userProviderId && match.provider.id !== valid.userProviderId)) {
        return jsonError(request, env, 404, "Your custom model is not available.", "model_unavailable");
      }
      resolvedProvider = match.provider;
      upstreamModelId = match.model.upstream_id;
      modelDisplayName = match.model.display_name;
    } else if (valid.userProviderId) {
      const provider = await getUserProvider(env, auth.profile.id, valid.userProviderId);
      if (!provider || !provider.enabled) {
        return jsonError(request, env, 404, "Your custom provider is not available.", "model_unavailable");
      }
      resolvedProvider = provider;
      const savedModel = await getUserModelForProvider(env, auth.profile.id, provider.id, valid.body.model);
      if (savedModel) {
        upstreamModelId = savedModel.upstream_id;
        modelDisplayName = savedModel.display_name;
      }
    }

    if (!resolvedProvider) {
      return jsonError(request, env, 404, "Your custom provider is not available.", "model_unavailable");
    }

    const decrypted = await decryptUserProviderKey(env, resolvedProvider.api_key_ciphertext);
    if (!decrypted.ok) {
      return jsonError(request, env, 503, "The server could not read your stored provider credentials.");
    }

    return executeByokChat(request, env, auth.profile.id, valid, {
      provider: userProviderToProviderRow(resolvedProvider),
      apiKey: decrypted.apiKey,
      upstreamModelId,
      modelDisplayName,
      userProviderId: resolvedProvider.id,
    }, ctx);
  }

  // -------------------------------------------------------------------------
  // Path 3: Default catalog model lookup (with automatic saved user-model fallback)
  // -------------------------------------------------------------------------
  const catalogQuery = (withPaid: boolean, withWeight: boolean) =>
    `catalog_models?select=id,display_name,upstream_id,capabilities${withPaid ? ",site_paid" : ""}${
      withWeight ? ",model_weight" : ""
    },providers!inner(*)&id=eq.${encodeURIComponent(
      valid.body.model,
    )}&enabled=eq.true&upstream_verified=eq.true&providers.enabled=eq.true&limit=1`;
  const lookupCatalog = async (): Promise<CatalogJoin | null> => {
    try {
      const rows = await sbJson<CatalogJoin[]>(env, catalogQuery(true, true));
      return rows[0] ?? null;
    } catch {
      try {
        const rows = await sbJson<CatalogJoin[]>(env, catalogQuery(true, false));
        return rows[0] ?? null;
      } catch {
        try {
          const rows = await sbJson<CatalogJoin[]>(env, catalogQuery(false, false));
          return rows[0] ?? null;
        } catch {
          return null;
        }
      }
    }
  };

  // Settings and the catalog are independent: fetch them together so the
  // first token does not wait on two sequential round trips.
  const [settings, catalog] = await Promise.all([
    getSettings(env).catch((): AppSettingsRow => ({
      id: true,
      signup_open: true,
      default_daily_token_limit: null,
      default_monthly_token_limit: null,
      updated_at: new Date().toISOString(),
    })),
    lookupCatalog(),
  ]);

  // If the model ID is not a site default model, check whether it belongs to
  // the signed-in user's own added providers BEFORE enforcing site credits/quotas.
  if (!catalog) {
    const userMatch = await getUserModelWithProvider(env, auth.profile.id, valid.body.model);
    if (userMatch) {
      const decrypted = await decryptUserProviderKey(env, userMatch.provider.api_key_ciphertext);
      if (!decrypted.ok) {
        return jsonError(request, env, 503, "The server could not read your stored provider credentials.");
      }
      return executeByokChat(request, env, auth.profile.id, valid, {
        provider: userProviderToProviderRow(userMatch.provider),
        apiKey: decrypted.apiKey,
        upstreamModelId: userMatch.model.upstream_id,
        modelDisplayName: userMatch.model.display_name,
        userProviderId: userMatch.provider.id,
      }, ctx);
    }
    // Diagnose whether the model exists and is enabled, yet hasn't passed
    // upstream provider verification (`upstream_verified = false`), so operators
    // and clients get an actionable error instead of an opaque 404.
    try {
      const unverified = await sbJson<Array<{ id: string; enabled: boolean; upstream_verified: boolean }>>(
        env,
        `catalog_models?select=id,enabled,upstream_verified&id=eq.${encodeURIComponent(valid.body.model)}&limit=1`,
      );
      if (unverified[0] && unverified[0].enabled && !unverified[0].upstream_verified) {
        return jsonError(
          request,
          env,
          503,
          "This model is enabled but has not passed provider verification yet. Run Test on its provider in the admin panel.",
          "model_unverified",
        );
      }
    } catch {
      // Ignore diagnostic lookup failures and fall back to standard 404.
    }
    return jsonError(request, env, 404, "This model is not available.", "model_unavailable");
  }

  // -------------------------------------------------------------------------
  // Site default model — enforce quota & atomic token-based credit reservation
  // -------------------------------------------------------------------------
  const billingSource: BillingSource = "site";
  if (typeof auth.profile.credits === "number" && auth.profile.credits <= 0) {
    return creditsExhaustedResponse(request, env, auth.profile.credits);
  }

  if (catalog.site_paid) {
    return jsonError(request, env, 403, "This model is reserved for paid plans.", "model_paid");
  }
  const provider = one(catalog.providers);
  if (!provider) {
    return jsonError(request, env, 404, "This model is not available.", "model_unavailable");
  }

  // Quota check and provider key lookup are independent: run them in parallel
  // so first-token latency does not pay for two sequential DB round trips.
  const [quotaResult, keysResult] = await Promise.all([
    checkQuota(env, auth.profile, settings).then(
      (quota) => ({ ok: true as const, quota }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
    listProviderKeys(env, provider.id).then(
      (list) => ({ ok: true as const, keys: list }),
      () => ({ ok: false as const, keys: [] }),
    ),
  ]);
  if (!quotaResult.ok) {
    // A configured token limit cannot be enforced without usage totals.
    if (quotaResult.error instanceof UsageUnavailableError) return usageUnavailableResponse(request, env);
    throw quotaResult.error;
  }
  const quota = quotaResult.quota;
  if (!quota.allowed && quota.reason) {
    const info = quotaMessage(quota.reason);
    return jsonError(request, env, quota.reason === "blocked" ? 403 : 429, info.message, info.code);
  }
  if (!keysResult.ok) {
    return jsonError(request, env, 503, "Models are temporarily unavailable. Please try again shortly.");
  }
  const keys = keysResult.keys;

  const started = Date.now();
  const skillReader = createRuntimeSkillReader({ env, requestUrl: request.url });
  // Every extra upstream call the site pays for (skill classifier, Mode B
  // rounds) is billed with the request that triggered it.
  const classifier = createClassifierAccounting();
  const auxiliary = classifier.calls;
  const hasDedicatedClassifier = Boolean(env.SKILL_CLASSIFIER_BASE_URL && env.SKILL_CLASSIFIER_API_KEY);
  // On the site's provider key the classifier may run on another model than the
  // chat (`SKILL_CLASSIFIER_MODEL`). That model needs its own registry row to
  // be billed: a missing row is flagged, never priced at the chat model's rate.
  const siteClassifierModel = env.SKILL_CLASSIFIER_MODEL || catalog.upstream_id;
  const catalogClassifierCaller: ClassifierCaller | undefined = hasDedicatedClassifier
    ? undefined
    : async ({ systemPrompt, transcript, model }) => {
        const judgeOutcome = await callWithRotation(
          env,
          provider,
          keys,
          (apiKey) =>
            Promise.resolve(
              buildUpstreamRequest(
                provider,
                apiKey,
                {
                  model: siteClassifierModel || model,
                  messages: [
                    { role: "system", content: systemPrompt },
                    { role: "user", content: transcript },
                  ],
                  temperature: 0,
                  max_tokens: CLASSIFIER_MAX_OUTPUT_TOKENS,
                },
                false,
              ),
            ),
          undefined,
          { ctx },
        );
        if (!judgeOutcome.response) throw new Error("catalog_classifier_failed");
        const json = await judgeOutcome.response.json();
        const normalized = normalizeJson(provider.api_format, json, { baseUrl: provider.base_url });
        classifier.record(
          provider.id,
          siteClassifierModel || model,
          normalized.usageDetail ?? emptyUsage(),
          systemPrompt.length + transcript.length,
          CLASSIFIER_MAX_OUTPUT_TOKENS,
        );
        return normalized.choices[0]?.message.content ?? "";
      };

  const skillCtx = await resolveSkillExecution({
    messages: valid.body.messages,
    skillMode: valid.skillMode,
    env,
    requestUrl: request.url,
    providerFormat: provider.api_format,
    model: catalog.upstream_id,
    reader: skillReader,
    callClassifier: catalogClassifierCaller,
    // Only the built-in transport (dedicated SKILL_CLASSIFIER_* endpoint) needs
    // the hook; the caller above records its own usage.
    ...(catalogClassifierCaller
      ? {}
      : {
          onClassifierCall: (call: ClassifierCall) =>
            classifier.record(
              DEDICATED_CLASSIFIER_PROVIDER,
              call.model,
              call.usage ?? emptyUsage(),
              call.inputChars,
              call.maxOutputTokens,
            ),
        }),
  });

  // ---- Dynamic billing: price, hold, atomic reservation --------------------
  let billable: BillableRequest | null = null;
  if (shouldChargeCredits(billingSource)) {
    let billing: BillingContext;
    let pricing: ModelPricing;
    /** The realistic cost of the request: what the balance must cover to start. */
    let hold: { credits: Decimal; costUsd: Decimal };
    /** The safe maximum (full `max_tokens`): what the reservation asks for. */
    let worstCase: { credits: Decimal; costUsd: Decimal };
    let inputEstimate: number;
    try {
      billing = await loadBillingContext(
        env,
        [
          { providerId: provider.id, upstreamId: catalog.upstream_id, modelId: catalog.id },
          ...(siteClassifierModel && siteClassifierModel !== catalog.upstream_id
            ? [{ providerId: provider.id, upstreamId: siteClassifierModel }]
            : []),
        ],
        settings,
      );
      pricing = requirePricing(billing, {
        providerId: provider.id,
        upstreamId: catalog.upstream_id,
        modelId: catalog.id,
      });
      const chatInputEstimate =
        estimateRequestInputTokens(valid.body.messages, skillCtx.readSkillTool, billing.settings) +
        conservativeTokenEstimate(skillCtx.modeASystemPrompt.length, billing.settings.estimateCharsPerToken);
      const classifierInputEstimate = conservativeTokenEstimate(
        classifier.inputChars,
        billing.settings.estimateCharsPerToken,
      );
      inputEstimate = chatInputEstimate + classifierInputEstimate;
      // The classifier may run on another model: its worst case is held at that
      // model's own price, so the hold can never be smaller than the bill. With
      // no price for it yet the chat model's price is the fallback estimate.
      const providerPolicy = policyFor(billing, provider.id);
      const maxOutputTokens = valid.body.max_tokens ?? 0;
      const chatWorst = estimateReservationHold(pricing, billing.settings, providerPolicy, {
        inputTokens: chatInputEstimate,
        maxOutputTokens,
      });
      const chatExpected = estimateReservationHold(pricing, billing.settings, providerPolicy, {
        inputTokens: chatInputEstimate,
        maxOutputTokens: expectedOutputTokens(chatInputEstimate, maxOutputTokens),
      });
      const classifierPricing = billing.pricing.get(pricingKey(provider.id, siteClassifierModel)) ?? pricing;
      const classifierHold = estimateReservationHold(classifierPricing, billing.settings, providerPolicy, {
        inputTokens: classifierInputEstimate,
        maxOutputTokens: classifier.outputTokens,
      });
      hold = {
        credits: chatExpected.credits.add(classifierHold.credits),
        costUsd: chatExpected.costUsd.add(classifierHold.costUsd),
      };
      worstCase = {
        credits: chatWorst.credits.add(classifierHold.credits),
        costUsd: chatWorst.costUsd.add(classifierHold.costUsd),
      };
    } catch (error) {
      if (error instanceof PricingUnavailableError) return pricingUnavailableResponse(request, env, error);
      return billingUnavailableResponse(request, env);
    }

    let reserved: CreditReservationHandle;
    try {
      // The reservation asks for the safe maximum, but a small balance is not
      // locked out: the request is refused only when the available balance
      // cannot cover the realistic cost. The database then holds whatever is
      // available and the final charge is still bounded by the balance.
      reserved = await reserveUserCredits(
        env,
        auth.profile.id,
        worstCase.credits,
        hold.credits,
        auth.profile.credits,
        requestId,
      );
    } catch (error) {
      // The credit engine is unreachable: refuse instead of billing non-atomically.
      if (error instanceof CreditEngineUnavailableError) return billingUnavailableResponse(request, env);
      throw error;
    }
    if (!reserved.ok) {
      return creditsExhaustedResponse(
        request,
        env,
        reserved.availableBalance,
        hold.credits.toNumber(),
        reserved.balance,
      );
    }
    billable = {
      userId: auth.profile.id,
      reservation: reserved,
      holdCapped: reserved.reservedAmount + 1e-9 < worstCase.credits.toNumber(),
      pricing,
      context: billing,
      providerPolicy: policyFor(billing, provider.id),
      providerId: provider.id,
      providerName: provider.name,
      modelId: catalog.id,
      modelName: catalog.display_name,
      requestId,
      hold,
      inputEstimateTokens: inputEstimate,
      startedAt: started,
    };
  }

  const settle = (outcome: RequestOutcome): Promise<SettlementSummary | null> =>
    billable
      ? settleBillableRequest(env, ctx, billable, {
          ...outcome,
          auxiliary: [...auxiliary, ...(outcome.auxiliary ?? [])],
        })
      : Promise.resolve(null);

  // Rounds of the Mode B tool loop, kept even when it falls back to Mode A:
  // those upstream calls happened and are billed.
  let modeBUsages: NormalizedUsage[] = [];

  // Mode B (optional `read_skill` tool loop) with automatic fallback to Mode A
  if (skillCtx.selection.mode === "tool" && skillCtx.readSkillTool && keys.length > 0) {
    const activeKeyRow = keys.find((k) => k.enabled) ?? keys[0];
    let decryptedKey: string | null = null;
    if (activeKeyRow) {
      try {
        decryptedKey = await decryptSecret(env.MASTER_ENCRYPTION_KEY ?? "", activeKeyRow.ciphertext);
      } catch {
        decryptedKey = null;
      }
    }
    if (decryptedKey) {
      const modeB = await tryExecuteSkillModeB({
        provider,
        apiKey: decryptedKey,
        baseBody: { ...valid.body, model: catalog.upstream_id },
        resolved: skillCtx,
        reader: skillReader,
        fetcher: (url, init) => safeFetch(new URL(String(url)), init ?? {}, { timeoutMs: 45_000 }),
      });
      modeBUsages = modeB.usages;
      if (modeB.usedMode === "tool" && modeB.normalized) {
        const text = modeB.normalized.choices[0]?.message.content ?? "";
        // The final round's usage travels in `reported`; earlier rounds are
        // auxiliary calls on the same model.
        const earlierRounds: AuxiliaryCall[] = modeBUsages
          .slice(0, -1)
          .map((usage) => ({ providerId: provider.id, upstreamId: catalog.upstream_id, usage }));
        const summary = await settle({
          reported: modeB.normalized.usageDetail ?? emptyUsage(),
          outputChars: text.length,
          interrupted: false,
          streamError: null,
          upstreamResponded: true,
          status: text ? "ok" : "empty",
          auxiliary: earlierRounds,
        });
        const charged = summary ? summary.charged.toNumber() : 0;
        const remainingBalance = summary && summary.balance ? summary.balance.toNumber() : null;
        const hdrs = {
          ...(summary
            ? billingHeaders(summary)
            : { "X-Billing-Source": billingSource, "X-Credits-Charged": "0" }),
          ...skillResponseHeaders(skillCtx, "tool"),
        };
        if (valid.stream) {
          return new Response(normalizedJsonToSse(modeB.normalized), {
            status: 200,
            headers: apiHeaders(request, env, {
              ...hdrs,
              "Content-Type": "text/event-stream; charset=utf-8",
              "Cache-Control": "no-store",
              "X-Accel-Buffering": "no",
            }),
          });
        }
        return new Response(
          JSON.stringify({
            ...modeB.normalized,
            billing: {
              charged,
              balance: remainingBalance,
              source: billingSource,
              usageSource: summary?.usageSource ?? "none",
              settlementStatus: summary?.settlementStatus ?? "not_billed",
            },
          }),
          {
            status: 200,
            headers: apiHeaders(request, env, {
              ...hdrs,
              "Content-Type": "application/json; charset=utf-8",
            }),
          },
        );
      }
    }
  }

  // Mode A (default direct system-prompt injection, and automatic fallback from Mode B)
  const effectiveMessages = injectSkillSystemPrompt(valid.body.messages, skillCtx.modeASystemPrompt, {
    intent: skillCtx.needsPreview ? "build" : "chat",
    agentMode: false, // direct admin model never claims the Harnex identity (rule 4.4)
  });
  const effectiveBody = { ...valid.body, messages: effectiveMessages };
  const modeBRounds: AuxiliaryCall[] = modeBUsages.map((usage) => ({
    providerId: provider.id,
    upstreamId: catalog.upstream_id,
    usage,
  }));

  const build = (apiKey: string) => {
    const upstreamRequest = buildUpstreamRequest(
      provider,
      apiKey,
      { ...effectiveBody, model: catalog.upstream_id },
      valid.stream,
    );
    return Promise.resolve(upstreamRequest);
  };

  const outcome = await callWithRotation(env, provider, keys, build, (line) => {
    console.warn(`[server-chat] ${line}`);
  }, { ctx, deadlineAt: started + FIRST_BYTE_BUDGET_MS });

  if (!outcome.response) {
    // Nothing answered: no tokens were consumed, so the hold is released in
    // the background while the error is returned immediately.
    const failure = outcome.failure ?? { status: 503, message: "This model is temporarily unavailable." };
    runInBackground(ctx, settle({
      reported: emptyUsage(),
      outputChars: 0,
      interrupted: false,
      streamError: null,
      upstreamResponded: false,
      status: failure.status >= 500 ? "error" : "rejected",
      auxiliary: modeBRounds,
    }));
    return jsonError(request, env, failure.status, failure.message, "model_unavailable");
  }

  const upstream = outcome.response;
  const contentType = upstream.headers.get("content-type") ?? "";
  const previewHeaders = skillResponseHeaders(skillCtx, "direct");

  if (valid.stream && contentType.includes("event-stream") && upstream.body) {
    const stream = pipeNormalizedStream(
      provider.api_format,
      upstream.body,
      async (stats) => {
        const summary = await settle({
          reported: stats.usage ?? emptyUsage(),
          outputChars: stats.textChars,
          interrupted: Boolean(stats.interrupted),
          streamError: stats.streamError ?? null,
          upstreamResponded: true,
          status: stats.streamError ? "error" : stats.interrupted ? "interrupted" : "ok",
          auxiliary: modeBRounds,
        });
        return {
          charged: summary ? summary.charged.toNumber() : 0,
          balance: summary && summary.balance ? summary.balance.toNumber() : null,
          billingSource,
          usageSource: summary?.usageSource ?? "none",
          settlementStatus: summary?.settlementStatus ?? "not_billed",
        };
      },
      { baseUrl: provider.base_url },
      { buildMode: skillCtx.needsPreview, startInFence: valid.continueInFence },
    );
    return new Response(stream, {
      status: 200,
      headers: apiHeaders(request, env, {
        "X-Billing-Source": billingSource,
        "X-Credits-Charged": shouldChargeCredits(billingSource) ? "pending" : "0",
        ...previewHeaders,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      }),
    });
  }

  const payload = await upstream.json().catch(() => null);
  const normalized = normalizeJson(provider.api_format, payload, { baseUrl: provider.base_url });
  const text = normalized.choices[0]?.message.content ?? "";
  const summary = await settle({
    reported: normalized.usageDetail ?? emptyUsage(),
    outputChars: text.length,
    interrupted: false,
    streamError: null,
    upstreamResponded: true,
    status: text ? "ok" : "empty",
    auxiliary: modeBRounds,
  });
  const charged = summary ? summary.charged.toNumber() : 0;
  const remainingBalance = summary && summary.balance ? summary.balance.toNumber() : null;

  // B3: strip planning/reasoning prose from the non-streamed reply too.
  if (normalized.choices[0]?.message) {
    normalized.choices[0].message.content = filterChatText(text, { buildMode: skillCtx.needsPreview });
  }
  return new Response(
    JSON.stringify({
      ...normalized,
      billing: {
        charged,
        balance: remainingBalance,
        source: billingSource,
        usageSource: summary?.usageSource ?? "none",
        settlementStatus: summary?.settlementStatus ?? "not_billed",
      },
    }),
    {
      status: 200,
      headers: apiHeaders(request, env, {
        ...(summary
          ? billingHeaders(summary)
          : { "X-Billing-Source": billingSource, "X-Credits-Charged": "0" }),
        ...previewHeaders,
        "Content-Type": "application/json; charset=utf-8",
      }),
    },
  );
}

export function profileDisplay(profile: ProfileRow): string {
  return profile.display_name ?? profile.email;
}
