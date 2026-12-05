// Shared logic chatClient; change this helper here and update callers if its contract changes.
import {
  classifyException,
  classifyHttpStatus,
  COARENA_ENDPOINTS,
  extractErrorMessage,
  isOpenRouterHost,
  isServerOnlyCorsHost,
  makeApiError,
  makeHttpError,
  readJsonSafe,
  redactKey,
  requestHeaders,
  resolveProxyUrl,
  timedFetch,
  proxiedUrl,
  withSameOriginProxyInit,
} from "@/lib/http";
import { redactSecrets } from "@/lib/errors";
import { STREAM_IDLE_MS, createIdleWatchdog } from "@/lib/idleWatchdog";
import { joinUrl } from "@/lib/normalize";
import { learnedOutputLimit, parseMaxTokensLimit, rememberOutputLimit } from "@/lib/outputLimit";
import { SSEDecoder, getPath, parseStreamEvent } from "@/lib/sse";
import { sanitizeScratchpadLeakage } from "@/lib/streamSanitizer";
import type {
  ChatMessageInput,
  ChatParams,
  ModelPricing,
  Provider,
  StreamDelta,
  StreamUsage,
} from "@/lib/types";

export function defaultChatPath(provider: Provider, modelId: string): string {
  if (provider.apiFormat === "custom") {
    const endpoint = provider.custom?.endpoint?.trim() || "/chat/completions";
    return endpoint.replace(/\{\{\s*model\s*\}\}/g, encodeURIComponent(stripModelsPrefix(modelId)));
  }
  const override = provider.paths.chat?.trim();
  if (override) return override.replace(/\{\{\s*model\s*\}\}/g, encodeURIComponent(stripModelsPrefix(modelId)));
  switch (provider.apiFormat) {
    case "anthropic":
      return "/messages";
    case "gemini":
      return `/models/${encodeURIComponent(stripModelsPrefix(modelId))}:streamGenerateContent?alt=sse`;
    default:
      return "/chat/completions";
  }
}

export function isManagedProvider(provider: Provider): boolean {
  return provider.managed === true;
}

/**
 * Some gateways (xKiro among them) accept EITHER `Authorization: Bearer` OR
 * `x-api-key`, while others only honor one style. When the provider was
 * configured with (or fell back to) the wrong one, the chat call dies with a
 * bare 401 "Missing/Invalid key" even though the key is fine. Detect that
 * exact response and retry once with the other style before giving up.
 */
const AUTH_REJECTION_PATTERNS =
  /(missing clientapikey|missing api key|no api key|api key is required|invalid api key|invalid_api_key|incorrect api key|apikey is missing|authentication_error|unauthorized)/i;

export function alternateAuthProvider(provider: Provider): Provider {
  const current = (provider.auth?.header ?? "").trim().toLowerCase();
  const auth =
    current === "x-api-key"
      ? { header: "Authorization", prefix: "Bearer " }
      : { header: "x-api-key", prefix: "" };
  return { ...provider, auth };
}

export async function matchesAuthRejection(response: Response): Promise<boolean> {
  if (response.status !== 401 && response.status !== 403) return false;
  try {
    const text = await response.clone().text();
    return AUTH_REJECTION_PATTERNS.test(text);
  } catch {
    // Opaque streams we cannot peek at — trust the bare 401 as an auth signal.
    return response.status === 401;
  }
}

/** Returns `response` unchanged, or the result of one alternate-auth-style retry. */
async function retryWithAlternateAuth(
  response: Response,
  provider: Provider,
  apiKey: string,
  run: (headers: ReturnType<typeof requestHeaders>) => Promise<Response>,
): Promise<Response> {
  // OpenRouter and Numes strictly use `Authorization: Bearer` — retrying with
  // `x-api-key` only triggers a generic 401 and wastes a round trip.
  if (isOpenRouterHost(provider.baseUrl) || isServerOnlyCorsHost(provider.baseUrl)) return response;
  if (!(await matchesAuthRejection(response))) return response;
  try {
    const altHeaders = requestHeaders(alternateAuthProvider(provider), apiKey);
    const altResponse = await run(altHeaders);
    if (altResponse.ok || (altResponse.status !== 401 && altResponse.status !== 403)) {
      await response.body?.cancel().catch(() => undefined);
      return altResponse;
    }
    await altResponse.body?.cancel().catch(() => undefined);
    return response;
  } catch {
    return response; // keep the original 401/403 if the retry itself fails
  }
}

export function modelsUrl(provider: Provider): string {
  if (isManagedProvider(provider)) return COARENA_ENDPOINTS.models;
  const override = provider.paths.models?.trim() || provider.custom?.modelsPath?.trim();
  if (override) return joinUrl(provider.baseUrl, override);
  return joinUrl(provider.baseUrl, "/models");
}

export function chatUrl(provider: Provider, modelId: string): string {
  if (isManagedProvider(provider)) return COARENA_ENDPOINTS.chat;
  return joinUrl(provider.baseUrl, defaultChatPath(provider, modelId));
}

export function stripModelsPrefix(modelId: string): string {
  return modelId.replace(/^models\//i, "");
}

function imagePart(format: Provider["apiFormat"], image: { mimeType: string; data: string }) {
  if (format === "anthropic") {
    return { type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } };
  }
  if (format === "gemini") {
    return { inlineData: { mimeType: image.mimeType, data: image.data } };
  }
  return { type: "image_url", image_url: { url: `data:${image.mimeType};base64,${image.data}` } };
}

export function buildOpenAIMessages(messages: ChatMessageInput[]) {
  return messages.map((m) => {
    const hasMedia = (m.images && m.images.length > 0) || (m.videos && m.videos.length > 0);
    if (!hasMedia) return { role: m.role, content: m.content };
    const parts: unknown[] = [];
    if (m.content) parts.push({ type: "text", text: m.content });
    for (const image of m.images ?? []) parts.push(imagePart("openai", image));
    for (const video of m.videos ?? []) {
      parts.push({ type: "video_url", video_url: { url: `data:${video.mimeType};base64,${video.data}` } });
    }
    return { role: m.role, content: parts };
  });
}

/**
 * Anthropic and Gemini expect turns to alternate. A project snapshot sent in several parts (or an unanswered message
 * followed by a new one) puts two messages of the same role next to each other: they are joined into one.
 */
export function mergeAdjacentSameRole(messages: ChatMessageInput[]): ChatMessageInput[] {
  const out: ChatMessageInput[] = [];
  for (const message of messages) {
    const previous = out[out.length - 1];
    if (previous && previous.role === message.role && message.role !== "system") {
      out[out.length - 1] = {
        ...previous,
        content: [previous.content, message.content].filter(Boolean).join("\n\n"),
        ...(previous.images || message.images ? { images: [...(previous.images ?? []), ...(message.images ?? [])] } : {}),
        ...(previous.videos || message.videos ? { videos: [...(previous.videos ?? []), ...(message.videos ?? [])] } : {}),
      };
    } else {
      out.push(message);
    }
  }
  return out;
}

export function buildAnthropicMessages(messages: ChatMessageInput[]) {
  return mergeAdjacentSameRole(messages.filter((m) => m.role !== "system"))
    .map((m) => {
      const parts: unknown[] = [];
      if (m.content) parts.push({ type: "text", text: m.content });
      for (const image of m.images ?? []) parts.push(imagePart("anthropic", image));
      const content = parts.length === 0 ? m.content : parts.length === 1 && m.content ? m.content : parts;
      return { role: m.role, content };
    });
}

export function buildGeminiContents(messages: ChatMessageInput[]) {
  return mergeAdjacentSameRole(messages.filter((m) => m.role !== "system"))
    .map((m) => {
      const parts: unknown[] = [];
      if (m.content) parts.push({ text: m.content });
      for (const image of m.images ?? []) parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
      for (const video of m.videos ?? []) parts.push({ inlineData: { mimeType: video.mimeType, data: video.data } });
      return { role: m.role === "assistant" ? "model" : "user", parts };
    });
}

export function renderTemplate(template: string, vars: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) => {
    if (!(key in vars)) return match;
    return JSON.stringify(vars[key]);
  });
}

export function buildBody(
  provider: Provider,
  modelId: string,
  messages: ChatMessageInput[],
  params: ChatParams,
  stream: boolean,
): Record<string, unknown> {
  const systemMessages = messages.filter((m) => m.role === "system");
  const system = systemMessages.map((m) => m.content).join("\n\n");
  switch (provider.apiFormat) {
    case "anthropic": {
      const body: Record<string, unknown> = {
        model: stripModelsPrefix(modelId),
        max_tokens: Math.max(1, params.maxTokens || 4096),
        messages: buildAnthropicMessages(messages),
        stream,
        temperature: params.temperature,
      };
      if (params.topP < 1) body.top_p = params.topP;
      if (system) body.system = system;
      return body;
    }
    case "gemini": {
      const body: Record<string, unknown> = {
        contents: buildGeminiContents(messages),
        generationConfig: {
          temperature: params.temperature,
          topP: params.topP,
          maxOutputTokens: params.maxTokens,
        },
      };
      if (system) body.systemInstruction = { parts: [{ text: system }] };
      return body;
    }
    case "custom": {
      const template = provider.custom?.bodyTemplate ?? "";
      if (!template.trim()) throw makeApiError("unknown", "Custom body template is empty");
      const messagesForTemplate = messages.map((m) => ({ role: m.role, content: m.content }));
      const rendered = renderTemplate(template, {
        model: stripModelsPrefix(modelId),
        messages: messagesForTemplate,
        temperature: params.temperature,
        top_p: params.topP,
        max_tokens: params.maxTokens,
        stream,
      });
      try {
        return JSON.parse(rendered) as Record<string, unknown>;
      } catch (err) {
        throw makeApiError(
          "unknown",
          `Custom body template is not valid JSON after substitution: ${err instanceof Error ? err.message : ""}`,
        );
      }
    }
    default: {
      const clampedMaxTokens =
        typeof params.maxTokens === "number" && Number.isFinite(params.maxTokens) && params.maxTokens > 0
          ? Math.min(131_072, Math.max(1, Math.round(params.maxTokens)))
          : undefined;
      const body: Record<string, unknown> = {
        model: stripModelsPrefix(modelId),
        messages: [...systemMessages, ...messages.filter((m) => m.role !== "system")].map((m) => {
          if (!m.images?.length && !m.videos?.length) return { role: m.role, content: m.content };
          const parts: unknown[] = [];
          if (m.content) parts.push({ type: "text", text: m.content });
          for (const image of m.images ?? []) parts.push(imagePart(provider.apiFormat, image));
          return { role: m.role, content: parts };
        }),
        stream,
        temperature: params.temperature,
        top_p: params.topP,
        ...(clampedMaxTokens !== undefined ? { max_tokens: clampedMaxTokens } : {}),
      };
      if (stream) body.stream_options = { include_usage: true };
      if (params.reasoningEffort) body.reasoning_effort = params.reasoningEffort;
      return body;
    }
  }
}

export async function listModels(
  provider: Provider,
  apiKey: string,
  proxyUrl?: string,
  signal?: AbortSignal,
): Promise<{ id: string; name?: string; contextWindow?: number; pricing?: ModelPricing }[]> {
  const url = modelsUrl(provider);
  const headers = requestHeaders(provider, apiKey);
  headers.Accept = "application/json";
  const init: RequestInit = { method: "GET", headers };
  const timeout = provider.timeoutMs;
  let response: Response;
  try {
    response = (
      await timedFetch(url, init, timeout, {
        signal,
        proxyUrl: provider.useProxy ? resolveProxyUrl(proxyUrl) : undefined,
      })
    ).response;
    if (
      provider.useProxy &&
      !isManagedProvider(provider) &&
      !isServerOnlyCorsHost(provider.baseUrl) &&
      response.headers.get("x-openharnex-proxy") !== "1" &&
      (isBrokenProxyResponse(response) || ((response.status === 403 || response.status === 503) && !proxyUrl?.trim()))
    ) {
      try {
        const direct = await timedFetch(url, init, timeout, { signal });
        await response.body?.cancel().catch(() => undefined);
        response = direct.response;
      } catch {
        // Keep original proxy response if direct attempt fails.
      }
    }
  } catch (err) {
    const kind = (err as { kind?: string }).kind;
    if (provider.useProxy) {
      response = (await timedFetch(url, init, timeout, { signal })).response;
    } else {
      if (kind !== "cors") throw err;
      response = (
        await timedFetch(url, init, timeout, { signal, proxyUrl: resolveProxyUrl(proxyUrl) })
      ).response;
    }
  }
  if (!isManagedProvider(provider) && apiKey && (response.status === 401 || response.status === 403)) {
    response = await retryWithAlternateAuth(response, provider, apiKey, async (altHeaders) => {
      const altInit: RequestInit = { method: "GET", headers: { ...altHeaders, Accept: "application/json" } };
      try {
        return (
          await timedFetch(url, altInit, timeout, {
            signal,
            proxyUrl: provider.useProxy ? resolveProxyUrl(proxyUrl) : undefined,
          })
        ).response;
      } catch (err) {
        const kind = (err as { kind?: string }).kind;
        if (provider.useProxy || kind !== "cors") throw err;
        return (
          await timedFetch(url, altInit, timeout, { signal, proxyUrl: resolveProxyUrl(proxyUrl) })
        ).response;
      }
    });
  }
  if (!response.ok) {
    const payload = await readJsonSafe(response);
    throw makeHttpError(
      response.status,
      extractErrorMessage(payload) ?? `HTTP ${response.status} from ${url}`,
    );
  }
  const payload = await readJsonSafe(response);
  return parseModelList(payload);
}

export function parseModelList(payload: unknown): { id: string; name?: string; contextWindow?: number; pricing?: ModelPricing }[] {
  const root = payload as Record<string, unknown> | null;
  let items: unknown[] = [];
  if (Array.isArray(payload)) items = payload;
  else if (root && Array.isArray(root.data)) items = root.data;
  else if (root && Array.isArray(root.models)) items = root.models;
  else if (root && root.data && Array.isArray((root.data as Record<string, unknown>).models)) {
    items = (root.data as Record<string, unknown>).models as unknown[];
  }
  const out: { id: string; name?: string; contextWindow?: number; pricing?: ModelPricing }[] = [];
  for (const item of items) {
    if (typeof item === "string") {
      out.push({ id: stripModelsPrefix(item) });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rawId = rec.id ?? rec.name ?? rec.model ?? rec.slug;
    if (typeof rawId !== "string") continue;
    const id = stripModelsPrefix(rawId);

    // Filter out pure non-text output models when `architecture.output_modalities` is explicit.
    const arch = rec.architecture as Record<string, unknown> | undefined;
    const outMods = Array.isArray(arch?.output_modalities)
      ? (arch.output_modalities as unknown[]).filter((m): m is string => typeof m === "string").map((m) => m.toLowerCase())
      : [];
    if (outMods.length > 0 && !outMods.includes("text")) continue;
    const hasNonTextOutput = outMods.some((m) => m !== "text");
    const explicitFreeTag = /(?::free|\/free|-free)$/i.test(id) || id.toLowerCase().includes(":free");

    const name =
      typeof rec.display_name === "string" && rec.display_name.trim()
        ? rec.display_name.trim()
        : typeof rec.displayName === "string" && rec.displayName.trim()
          ? rec.displayName.trim()
          : typeof rec.name === "string" && rec.name.trim() && rec.name.trim() !== rawId
            ? rec.name.trim()
            : undefined;
    const context =
      typeof rec.context_length === "number"
        ? rec.context_length
        : typeof rec.context_window === "number"
          ? rec.context_window
          : typeof rec.inputTokenLimit === "number"
            ? rec.inputTokenLimit
            : undefined;
    let pricing: ModelPricing | undefined;
    const p = rec.pricing as Record<string, unknown> | undefined;
    if (p && (typeof p.prompt === "string" || typeof p.prompt === "number")) {
      const prompt = Number(p.prompt);
      const completion = Number(p.completion ?? 0);
      // Ignore negative sentinel prices (e.g. `openrouter/auto` reports -1) and
      // avoid marking audio/image request-billed models (e.g. `google/lyria-3-*`) as $0 free.
      if (Number.isFinite(prompt) && Number.isFinite(completion) && prompt >= 0 && completion >= 0) {
        if (!(prompt === 0 && completion === 0 && hasNonTextOutput && !explicitFreeTag)) {
          pricing = { prompt: prompt * 1_000_000, completion: completion * 1_000_000 };
        }
      }
    }
    out.push({ id, name, contextWindow: context, pricing });
  }
  return out;
}

function extractReasoningText(payload: unknown): string {
  const direct =
    getPath(payload, "choices[0].message.reasoning_content") ??
    getPath(payload, "choices[0].message.reasoning") ??
    getPath(payload, "choices[0].delta.reasoning_content") ??
    getPath(payload, "choices[0].delta.reasoning");
  if (typeof direct === "string" && direct) return direct;
  const details = getPath(payload, "choices[0].message.reasoning_details");
  if (Array.isArray(details)) {
    return details
      .map((item) => {
        if (!item || typeof item !== "object") return "";
        const rec = item as Record<string, unknown>;
        if (typeof rec.text === "string") return rec.text;
        if (typeof rec.summary === "string") return rec.summary;
        return "";
      })
      .join("");
  }
  return "";
}

export function extractText(provider: Provider, payload: unknown): string {
  if (!payload) return "";
  if (typeof payload === "string") return payload;
  switch (provider.apiFormat) {
    case "anthropic": {
      const content = getPath(payload, "content");
      if (Array.isArray(content)) {
        return content
          .map((part) => (part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string"
            ? ((part as Record<string, unknown>).text as string)
            : ""))
          .join("");
      }
      return "";
    }
    case "gemini": {
      const parts = getPath(payload, "candidates[0].content.parts");
      if (Array.isArray(parts)) {
        return parts
          .map((part) => {
            if (!part || typeof part !== "object") return "";
            const rec = part as Record<string, unknown>;
            if (rec.thought === true) return "";
            return typeof rec.text === "string" ? rec.text : "";
          })
          .join("");
      }
      return "";
    }
    case "custom": {
      const value = getPath(payload, provider.custom?.textPath || "choices[0].message.content");
      return typeof value === "string" ? value : "";
    }
    default: {
      const value = getPath(payload, "choices[0].message.content");
      if (typeof value === "string" && value.length > 0) return value;
      if (Array.isArray(value)) {
        const joined = value
          .map((part) =>
            part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string"
              ? ((part as Record<string, unknown>).text as string)
              : "",
          )
          .join("");
        if (joined) return joined;
      }
      const arrayValue = getPath(payload, "choices[0].delta.content");
      if (typeof arrayValue === "string" && arrayValue.length > 0) return arrayValue;
      return typeof value === "string" ? value : "";
    }
  }
}

export interface StreamChatOptions {
  provider: Provider;
  apiKey: string;
  modelId: string;
  messages: ChatMessageInput[];
  params: ChatParams;
  signal: AbortSignal;
  proxyUrl?: string;
  /**
   * Set when the app raised the output budget above the user's own setting (a build needs room for a whole page).
   * If the provider then refuses the request with a 400/422 whose wording cannot be read, it is asked once more
   * with this value: what the user had set, which is what worked before.
   */
  fallbackMaxTokens?: number;
  onDelta: (delta: StreamDelta) => void;
}

export interface StreamChatResult {
  text: string;
  reasoning: string;
  usage: StreamUsage;
  latencyMs: number;
  firstTokenMs?: number;
  finishReason?: string;
  /**
   * True when the stream ended the way a stream ends (a finish reason, `[DONE]` or Anthropic's `message_stop`).
   * False means the connection just stopped and the reply may be incomplete.
   */
  terminated?: boolean;
  /**
   * Server-reported settlement for site-billed router traffic. Absent for BYOK
   * providers (which never charge credits) and for older servers.
   */
  billing?: { charged: number; balance: number | null; source: "site" | "byok" };
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

function isBrokenProxyResponse(res: Response): boolean {
  if (res.headers.get("x-openharnex-proxy") === "1") {
    return false;
  }
  if (res.status === 404 || res.status === 405 || res.status === 501 || res.status === 502 || res.status === 503) {
    return true;
  }
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (ct.includes("text/html") || ct.includes("application/xhtml")) {
    return true;
  }
  return false;
}

function foldSystemMessagesIntoUser(rawMessages: unknown): unknown {
  if (!Array.isArray(rawMessages)) return rawMessages;
  const sysParts: string[] = [];
  const rest: Array<Record<string, unknown>> = [];
  for (const item of rawMessages) {
    if (!item || typeof item !== "object") continue;
    const msg = item as Record<string, unknown>;
    if (msg.role === "system" || msg.role === "developer") {
      if (typeof msg.content === "string" && msg.content.trim()) {
        sysParts.push(msg.content.trim());
      }
    } else {
      rest.push({ ...msg });
    }
  }
  if (sysParts.length === 0 || rest.length === 0) return rawMessages;
  const prefix = sysParts.join("\n\n");
  const firstUserIdx = rest.findIndex((m) => m.role === "user");
  const targetIdx = firstUserIdx >= 0 ? firstUserIdx : 0;
  const target = rest[targetIdx]!;
  if (typeof target.content === "string") {
    rest[targetIdx] = { ...target, content: `${prefix}\n\n${target.content}` };
  } else if (Array.isArray(target.content)) {
    rest[targetIdx] = { ...target, content: [{ type: "text", text: prefix }, ...target.content] };
  }
  return rest;
}

/**
 * Direct-first with automatic same-origin proxy fallback on CORS failure — and
 * automatic direct fallback when `useProxy` is enabled on a deployment whose
 * `/api/proxy` is absent (404/405/HTML SPA fallback) or blocked by iframe
 * Fetch Metadata (`Sec-Fetch-Site: cross-site` -> 403/503) for CORS-capable
 * gateways such as OpenRouter.
 */
async function fetchWithCorsFallback(
  url: string,
  init: RequestInit,
  provider: Provider,
  proxyUrl: string | undefined,
): Promise<Response> {
  // Managed providers already talk to our own origin; never proxy again.
  if (isManagedProvider(provider)) return fetch(url, init);
  const proxyTarget = proxiedUrl(url, resolveProxyUrl(proxyUrl));
  const proxyInit = withSameOriginProxyInit(proxyTarget, init);
  const mustUseServerProxy = provider.useProxy || isServerOnlyCorsHost(provider.baseUrl);
  if (mustUseServerProxy) {
    try {
      const proxied = await fetch(proxyTarget, proxyInit);
      const fromLiveProxy = proxied.headers.get("x-openharnex-proxy") === "1";
      if (
        !fromLiveProxy &&
        !isServerOnlyCorsHost(provider.baseUrl) &&
        (isBrokenProxyResponse(proxied) ||
          (proxied.status === 403 && !proxyUrl?.trim())) &&
        !init.signal?.aborted
      ) {
        try {
          const direct = await fetch(url, init);
          await proxied.body?.cancel().catch(() => undefined);
          return direct;
        } catch {
          return proxied;
        }
      }
      return proxied;
    } catch (err) {
      if (init.signal?.aborted || isServerOnlyCorsHost(provider.baseUrl)) throw err;
      return fetch(url, init);
    }
  }
  try {
    return await fetch(url, init);
  } catch (err) {
    if (init.signal?.aborted || classifyException(err, false) !== "cors") throw err;
    return fetch(proxyTarget, proxyInit);
  }
}

export async function streamChat(options: StreamChatOptions): Promise<StreamChatResult> {
  const { provider, apiKey, modelId, messages, params, signal, proxyUrl, onDelta } = options;
  const url = chatUrl(provider, modelId);
  const headers = requestHeaders(provider, apiKey);
  // A provider that has already told us how much it can write is not asked for more.
  const limitKey = `${provider.id}:${modelId}`;
  const knownLimit = learnedOutputLimit(limitKey);
  let requestedTokens = knownLimit && params.maxTokens > knownLimit ? knownLimit : params.maxTokens;
  let body = buildBody(provider, modelId, messages, requestedTokens === params.maxTokens ? params : { ...params, maxTokens: requestedTokens }, true);

  const started = performance.now();
  let firstTokenMs: number | undefined;
  const controller = new AbortController();
  let connectTimedOut = false;
  const connectTimer = setTimeout(() => {
    connectTimedOut = true;
    controller.abort();
  }, Math.max(5000, provider.timeoutMs));
  const onAbort = () => controller.abort();
  signal.addEventListener("abort", onAbort, { once: true });

  let response: Response;
  try {
    response = await fetchWithCorsFallback(
      url,
      {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
        cache: "no-store",
      },
      provider,
      proxyUrl,
    );
  } catch (err) {
    clearTimeout(connectTimer);
    signal.removeEventListener("abort", onAbort);
    if (isAbort(err) && !connectTimedOut && signal.aborted) throw makeApiError("unknown", "aborted");
    const kind = classifyException(err, connectTimedOut);
    throw makeApiError(
      kind,
      connectTimedOut
        ? `No response within ${Math.round(provider.timeoutMs / 1000)}s`
        : err instanceof Error
          ? err.message
          : "Network request failed",
    );
  }

  if (!isManagedProvider(provider) && apiKey && (response.status === 401 || response.status === 403)) {
    response = await retryWithAlternateAuth(response, provider, apiKey, (altHeaders) =>
      fetchWithCorsFallback(
        url,
        {
          method: "POST",
          headers: altHeaders,
          body: JSON.stringify(body),
          signal: controller.signal,
          cache: "no-store",
        },
        provider,
        proxyUrl,
      ),
    );
  }
  clearTimeout(connectTimer);

  if (!response.ok) {
    // Retry once when an OpenAI-compatible / OpenRouter `:free` upstream rejects
    // `stream_options`, `top_p`, or `system`/`developer` role instructions (e.g.
    // Google AI Studio Gemma `:free` behind OpenRouter).
    if (response.status === 400 || response.status === 422) {
      const preview = await response.clone().text().catch(() => "");
      // "max_tokens is too large ... supports at most N": ask again for what the model can actually write, and
      // remember it so the next request does not fail the same way.
      const allowedTokens = parseMaxTokensLimit(preview);
      if (allowedTokens && allowedTokens < requestedTokens) {
        rememberOutputLimit(limitKey, allowedTokens);
        requestedTokens = allowedTokens;
        body = buildBody(provider, modelId, messages, { ...params, maxTokens: allowedTokens }, true);
        try {
          await response.body?.cancel().catch(() => undefined);
          response = await fetchWithCorsFallback(
            url,
            { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal, cache: "no-store" },
            provider,
            proxyUrl,
          );
        } catch {
          // Keep the original error handling below if the retry itself cannot be sent.
        }
      }
      const rejectParams =
        /stream_options|extra_forbidden|unrecognized|unknown field|additional properties|top_p.*temperature|temperature.*top_p/i.test(
          preview,
        );
      const rejectSystemRole =
        /developer instruction is not enabled|system (?:role|instruction|message)s? (?:is|are) not (?:supported|enabled|allowed)/i.test(
          preview,
        );
      if (rejectParams || rejectSystemRole) {
        const retryBody: Record<string, unknown> = { ...body };
        let changed = false;
        if (rejectParams) {
          if ("stream_options" in retryBody) {
            delete retryBody.stream_options;
            changed = true;
          }
          if ("top_p" in retryBody && /top_p/i.test(preview)) {
            delete retryBody.top_p;
            changed = true;
          }
        }
        if (rejectSystemRole && "messages" in retryBody) {
          const folded = foldSystemMessagesIntoUser(retryBody.messages);
          if (folded !== retryBody.messages) {
            retryBody.messages = folded;
            changed = true;
          }
          if ("stream_options" in retryBody) delete retryBody.stream_options;
        }
        if (changed) {
          try {
            await response.body?.cancel().catch(() => undefined);
            response = await fetchWithCorsFallback(
              url,
              {
                method: "POST",
                headers,
                body: JSON.stringify(retryBody),
                signal: controller.signal,
                cache: "no-store",
              },
              provider,
              proxyUrl,
            );
          } catch {
            // Keep original error handling below if retry fails.
          }
        }
      }
    }

    // The app raised the output budget above the user's own setting and the provider still refused the request in
    // words that could not be read: go back to what the user had set, which is what worked before. One extra try.
    const fallbackTokens = options.fallbackMaxTokens;
    if (
      !response.ok &&
      (response.status === 400 || response.status === 422) &&
      fallbackTokens !== undefined &&
      fallbackTokens > 0 &&
      fallbackTokens < requestedTokens
    ) {
      rememberOutputLimit(limitKey, fallbackTokens);
      requestedTokens = fallbackTokens;
      body = buildBody(provider, modelId, messages, { ...params, maxTokens: fallbackTokens }, true);
      try {
        await response.body?.cancel().catch(() => undefined);
        response = await fetchWithCorsFallback(
          url,
          { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal, cache: "no-store" },
          provider,
          proxyUrl,
        );
      } catch {
        // Keep the original error handling below if the retry itself cannot be sent.
      }
    }
  }

  if (!response.ok) {
    signal.removeEventListener("abort", onAbort);
    const payload = await readJsonSafe(response);
    let errMsg = extractErrorMessage(payload) ?? `HTTP ${response.status}`;
    if (/verified_email_required|verified email required/i.test(errMsg)) {
      throw makeApiError("auth", "error.numesVerifyEmail", response.status);
    }
    if (/cors_forbidden|origin is not allowed/i.test(errMsg)) {
      throw makeApiError("cors", "error.numesProxyRequired", response.status);
    }
    if (response.status === 402 && /funding_held|funding is on hold/i.test(errMsg)) {
      throw makeApiError("rate-limit", "error.fundingHeld", response.status);
    }
    if (response.status === 402 && /insufficient_credits|insufficient credits/i.test(errMsg)) {
      throw makeApiError("rate-limit", "error.providerInsufficientCredits", response.status);
    }
    if (/no endpoints found matching your data policy/i.test(errMsg)) {
      errMsg = `${errMsg} — Enable free model data policy at https://openrouter.ai/settings/privacy`;
    }
    throw makeHttpError(response.status, redactSecrets(errMsg));
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  const tookHeaders = performance.now() - started;

  if (contentType.includes("text/html") || contentType.includes("application/xhtml")) {
    signal.removeEventListener("abort", onAbort);
    await response.body?.cancel().catch(() => undefined);
    throw makeApiError(
      "http",
      "The provider endpoint returned an HTML page instead of an AI response. Verify the Base URL.",
      response.status,
    );
  }

  // A few gateways ignore stream:true and return a single JSON document.
  if (contentType.includes("application/json") && !contentType.includes("event-stream")) {
    signal.removeEventListener("abort", onAbort);
    const payload = await readJsonSafe(response);
    const text = extractText(provider, payload);
    const reasoning = extractReasoningText(payload);
    if (!text && !reasoning) {
      const errMessage = redactSecrets(
        extractErrorMessage(payload) ?? "The provider returned an empty response.",
      );
      throw makeApiError("unknown", errMessage);
    }
    return {
      text: text ? sanitizeScratchpadLeakage(text, { isStreaming: false }) : sanitizeScratchpadLeakage(reasoning, { isStreaming: false }),
      reasoning,
      usage: {},
      latencyMs: Math.round(performance.now() - started),
      firstTokenMs: Math.round(tookHeaders),
      terminated: true,
    };
  }

  const reader = response.body?.getReader();
  if (!reader) {
    signal.removeEventListener("abort", onAbort);
    throw makeApiError("unknown", "The response has no body to stream.");
  }

  const decoder = new TextDecoder();
  const sse = new SSEDecoder();
  let text = "";
  let reasoning = "";
  let usage: StreamUsage = {};
  let finishReason: string | undefined;
  let sawTerminal = false;

  // Time spent in the background does not count towards the 90 s of silence.
  const watchdog = createIdleWatchdog(STREAM_IDLE_MS, () => controller.abort());

  const consume = (event: import("@/lib/sse").SSEEvent) => {
    if (event.data.trim() === "[DONE]" || event.event === "message_stop") sawTerminal = true;
    const delta = parseStreamEvent(
      provider.apiFormat,
      event,
      provider.custom?.deltaPath ?? "choices[0].delta.content",
      provider.custom?.reasoningPath,
    );
    if (!delta) return;
    if (delta.error) {
      throw makeApiError("server", redactSecrets(delta.error));
    }
    if (delta.text) {
      if (firstTokenMs === undefined) firstTokenMs = Math.round(performance.now() - started);
      text += delta.text;
    }
    if (delta.reasoning) {
      if (firstTokenMs === undefined) firstTokenMs = Math.round(performance.now() - started);
      reasoning += delta.reasoning;
    }
    if (delta.usage) usage = { ...usage, ...delta.usage };
    if (delta.finish) finishReason = delta.finish;
    onDelta(delta);
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      watchdog.reset();
      const chunk = decoder.decode(value, { stream: true });
      if (!chunk) continue;
      if (provider.apiFormat === "custom" && provider.custom?.streamMode === "json") {
        // whole-document mode: buffer, then parse on completion
        text += chunk;
        continue;
      }
      for (const event of sse.push(chunk)) consume(event);
    }
    const tail = decoder.decode();
    if (tail) for (const event of sse.push(tail)) consume(event);
    for (const event of sse.flush()) consume(event);
  } catch (err) {
    if (isAbort(err) && signal.aborted) {
      return { text, reasoning, usage, latencyMs: Math.round(performance.now() - started), firstTokenMs, finishReason: "aborted" };
    }
    if (isAbort(err)) {
      throw makeApiError("timeout", `The stream stalled for ${Math.round(STREAM_IDLE_MS / 1000)} seconds and was stopped.`);
    }
    if (err instanceof Error && "kind" in err) throw err;
    // The response had already started (it was a 200 with a body), so this is the connection dying in the middle of
    // the reply, never a CORS problem: that can only happen before the first byte. `classifyException` calls every
    // TypeError ("network error", Safari's "Load failed", "terminated") a CORS error, which hid the real cause,
    // showed a "blocked by CORS" hint, and kept the interrupted reply from being picked up again.
    throw makeApiError("network", "error.network");
  } finally {
    watchdog.stop();
    signal.removeEventListener("abort", onAbort);
  }

  if (provider.apiFormat === "custom" && provider.custom?.streamMode === "json") {
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
    const extracted = extractText(provider, payload);
    text = extracted || text;
  }

  return {
    text,
    reasoning,
    usage,
    latencyMs: Math.round(performance.now() - started),
    firstTokenMs,
    finishReason,
    // Whole-document ("json") providers answer in one piece, so there is nothing to cut short.
    terminated:
      Boolean(finishReason) || sawTerminal || (provider.apiFormat === "custom" && provider.custom?.streamMode === "json"),
  };
}

export interface TestModelResult {
  ok: boolean;
  latencyMs: number;
  kind: ReturnType<typeof classifyHttpStatus> | "timeout" | "cors" | "network" | "unknown";
  message?: string;
  tokens?: number;
}

export async function testModel(
  provider: Provider,
  apiKey: string,
  modelId: string,
  proxyUrl?: string,
  signal?: AbortSignal,
): Promise<TestModelResult> {
  const url = chatUrl(provider, modelId);
  const headers = requestHeaders(provider, apiKey);
  const params: ChatParams = { temperature: 0, topP: 1, maxTokens: 16 };
  let body: Record<string, unknown>;
  try {
    body = buildBody(provider, modelId, [{ role: "user", content: "ping" }], params, false);
  } catch (err) {
    return { ok: false, latencyMs: 0, kind: "unknown", message: err instanceof Error ? err.message : "Invalid template" };
  }
  const started = performance.now();
  try {
    const init: RequestInit = { method: "POST", headers, body: JSON.stringify(body) };
    const first = await timedFetch(url, init, 15_000, {
      signal,
      proxyUrl: provider.useProxy ? resolveProxyUrl(proxyUrl) : undefined,
    }).catch(async (err: { kind?: string }) => {
      if (provider.useProxy || err.kind !== "cors") throw err;
      return timedFetch(url, init, 15_000, { signal, proxyUrl: resolveProxyUrl(proxyUrl) });
    });
    let { response } = first;
    const { latencyMs } = first;
    if (!isManagedProvider(provider) && apiKey && (response.status === 401 || response.status === 403)) {
      response = await retryWithAlternateAuth(response, provider, apiKey, (altHeaders) =>
        timedFetch(url, { method: "POST", headers: altHeaders, body: JSON.stringify(body) }, 15_000, {
          signal,
          proxyUrl: provider.useProxy ? resolveProxyUrl(proxyUrl) : undefined,
        }).then((result) => result.response),
      );
    }
    const payload = await readJsonSafe(response);
    const text = extractText(provider, payload) || extractReasoningText(payload);
    if (!response.ok) {
      return {
        ok: false,
        latencyMs,
        kind: classifyHttpStatus(response.status),
        message: redactSecrets(extractErrorMessage(payload) ?? `HTTP ${response.status}`),
      };
    }
    return { ok: true, latencyMs, kind: "ok", tokens: text ? text.length : 0 };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - started);
    if (err && typeof err === "object" && "kind" in err) {
      const apiErr = err as { kind: TestModelResult["kind"]; message?: string };
      return { ok: false, latencyMs, kind: apiErr.kind, message: apiErr.message };
    }
    return { ok: false, latencyMs, kind: "unknown", message: err instanceof Error ? err.message : "Request failed" };
  }
}
