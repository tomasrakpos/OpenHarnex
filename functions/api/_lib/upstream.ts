// Shared server logic upstream; update API callers when changing its contract.
import type { ApiFormat, ProviderRow } from "./providerKeys";
import { normalizeProviderBaseUrl } from "./urlGuard";
import { adaptUsage, StreamUsageTracker, type NormalizedUsage } from "./usageAdapters";
import { createChatChannelFilter } from "../../../src/lib/chatChannels";

export interface UpstreamToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface NormalizedToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessageParam {
  role: string;
  content: unknown;
  tool_call_id?: string;
  name?: string;
  tool_calls?: NormalizedToolCall[];
}

export interface ChatBody {
  model: string;
  messages: ChatMessageParam[];
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  stream?: boolean;
  tools?: UpstreamToolDefinition[];
  [key: string]: unknown;
}

function joinPath(base: string, path: string, format: ApiFormat): string {
  // Same canonical form the browser uses on save, so rows written before this
  // rule existed (https://api.openai.com instead of /v1) still resolve.
  const clean = normalizeProviderBaseUrl(base, format);
  if (clean.endsWith(path)) return clean;
  return `${clean}${path}`;
}

function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
        ? ((part as { text: string }).text)
        : ""))
      .join("");
  }
  return "";
}

/** Auth + custom headers for a provider. Never returned to the browser. */
export function authHeadersFor(provider: ProviderRow, key: string): Record<string, string> {
  return headerValue(provider, key);
}

const INVISIBLE_KEY_CHARS = /[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

export function sanitizeUpstreamApiKey(rawKey: string, prefix?: string | null): string {
  if (!rawKey) return "";
  let cleaned = rawKey.replace(INVISIBLE_KEY_CHARS, "").trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  const scheme = (prefix ?? "").trim();
  if (scheme && /^[A-Za-z0-9_-]+$/.test(scheme)) {
    const dupRe = new RegExp(`^${scheme}\\s+`, "i");
    while (dupRe.test(cleaned)) {
      cleaned = cleaned.replace(dupRe, "").trim();
    }
  } else if (/^bearer\s+/i.test(cleaned) && (!prefix || /bearer/i.test(prefix))) {
    cleaned = cleaned.replace(/^bearer\s+/i, "").trim();
  }
  return cleaned;
}

function isOpenRouterBaseUrl(baseUrl?: string | null): boolean {
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
  } catch {
    return /(?:^|\/\/)(?:[\w-]+\.)?openrouter\.ai(?:\/|$)/i.test(baseUrl);
  }
}

export function formatAuthHeaderValue(prefix: string | null | undefined, key: string): string {
  const cleanKey = sanitizeUpstreamApiKey(key, prefix);
  const rawPrefix = prefix ?? "";
  if (!rawPrefix) return cleanKey;
  // Ensure a space after word-style schemes like "Bearer" or "Token" when the
  // trailing space was accidentally omitted (e.g. "Bearer" -> "Bearer sk-...").
  if (/[A-Za-z0-9]$/.test(rawPrefix) && cleanKey && !/^\s/.test(cleanKey)) {
    return `${rawPrefix} ${cleanKey}`;
  }
  return `${rawPrefix}${cleanKey}`;
}

function headerValue(provider: ProviderRow, key: string, stream = false): Record<string, string> {
  const openRouterHeaders: Record<string, string> = {};
  if (isOpenRouterBaseUrl(provider.base_url)) {
    const existingKeys = Object.keys(provider.extra_headers ?? {}).map((k) => k.toLowerCase());
    if (!existingKeys.includes("http-referer")) openRouterHeaders["HTTP-Referer"] = "https://openharnex.app";
    if (!existingKeys.includes("x-title")) openRouterHeaders["X-Title"] = "OpenHarnex";
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: stream ? "text/event-stream, application/json" : "application/json",
    ...(stream ? { "Accept-Encoding": "identity" } : {}),
    ...openRouterHeaders,
    ...(provider.extra_headers ?? {}),
  };
  const cleanKey = sanitizeUpstreamApiKey(key, provider.auth_prefix);
  if (provider.auth_header && cleanKey) {
    headers[provider.auth_header] = formatAuthHeaderValue(provider.auth_prefix, cleanKey);
  }
  return headers;
}

/**
 * Remove `stream_options` from a JSON RequestInit body when an OpenAI-compatible
 * upstream gateway rejects unknown fields with HTTP 400/422.
 */
export function stripStreamOptions(init: RequestInit): RequestInit | null {
  if (typeof init.body !== "string") return null;
  try {
    const parsed = JSON.parse(init.body) as Record<string, unknown>;
    if (!("stream_options" in parsed)) return null;
    delete parsed.stream_options;
    return { ...init, body: JSON.stringify(parsed) };
  } catch {
    return null;
  }
}

export function buildUpstreamRequest(
  provider: ProviderRow,
  apiKey: string,
  body: ChatBody,
  stream: boolean,
): { url: string; init: RequestInit } {
  const headers = headerValue(provider, apiKey, stream);
  const format: ApiFormat = provider.api_format ?? "openai";

  if (format === "anthropic") {
    const system = body.messages
      .filter((message) => message.role === "system")
      .map((message) => textOfContent(message.content))
      .join("\n\n");
    const messages = body.messages
      .filter((message) => message.role !== "system")
      .map((message) => {
        if (message.role === "tool") {
          return {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: message.tool_call_id ?? "tool_1",
                content: textOfContent(message.content),
              },
            ],
          };
        }
        if (message.role === "assistant" && Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
          const blocks: Record<string, unknown>[] = [];
          const text = textOfContent(message.content);
          if (text) blocks.push({ type: "text", text });
          for (const tc of message.tool_calls) {
            blocks.push({
              type: "tool_use",
              id: tc.id,
              name: tc.name,
              input: tc.arguments,
            });
          }
          return { role: "assistant", content: blocks };
        }
        return { role: message.role === "assistant" ? "assistant" : "user", content: message.content };
      });
    const payload: Record<string, unknown> = {
      model: body.model,
      messages,
      max_tokens: Math.max(1, Number(body.max_tokens ?? 4096)),
      temperature: body.temperature ?? 0.7,
      stream,
    };
    if (body.top_p !== undefined) payload.top_p = body.top_p;
    if (system) payload.system = system;
    if (Array.isArray(body.tools) && body.tools.length > 0) {
      payload.tools = body.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }));
    }
    headers["anthropic-version"] = headers["anthropic-version"] ?? "2023-06-01";
    return {
      url: joinPath(provider.base_url, "/messages", format),
      init: { method: "POST", headers, body: JSON.stringify(payload) },
    };
  }

  if (format === "gemini") {
    const system = body.messages
      .filter((message) => message.role === "system")
      .map((message) => textOfContent(message.content))
      .join("\n\n");
    const contents = body.messages
      .filter((message) => message.role !== "system")
      .map((message) => {
        if (message.role === "tool") {
          return {
            role: "user",
            parts: [
              {
                functionResponse: {
                  name: message.name ?? "read_skill",
                  response: { content: textOfContent(message.content) },
                },
              },
            ],
          };
        }
        if (message.role === "assistant" && Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
          const parts: Record<string, unknown>[] = [];
          const text = textOfContent(message.content);
          if (text) parts.push({ text });
          for (const tc of message.tool_calls) {
            parts.push({
              functionCall: {
                name: tc.name,
                args: tc.arguments,
              },
            });
          }
          return { role: "model", parts };
        }
        return {
          role: message.role === "assistant" ? "model" : "user",
          parts: [{ text: textOfContent(message.content) }],
        };
      });
    const payload: Record<string, unknown> = {
      contents,
      generationConfig: {
        temperature: body.temperature ?? 0.7,
        topP: body.top_p ?? 1,
        maxOutputTokens: Math.max(1, Number(body.max_tokens ?? 4096)),
      },
    };
    if (system) payload.systemInstruction = { parts: [{ text: system }] };
    if (Array.isArray(body.tools) && body.tools.length > 0) {
      payload.tools = [
        {
          functionDeclarations: body.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ];
    }
    const key = provider.auth_header ? "" : apiKey;
    const cleanModel = body.model.replace(/^models\//i, "");
    const url = `${normalizeProviderBaseUrl(provider.base_url, format)}/models/${encodeURIComponent(cleanModel)}:${
      stream ? "streamGenerateContent?alt=sse" : "generateContent"
    }`;
    if (key) headers["x-goog-api-key"] = key;
    return { url, init: { method: "POST", headers, body: JSON.stringify(payload) } };
  }

  const openaiMessages = body.messages.map((message) => {
    if (message.role === "tool") {
      return {
        role: "tool",
        tool_call_id: message.tool_call_id ?? "tool_1",
        content: textOfContent(message.content),
      };
    }
    if (message.role === "assistant" && Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
      return {
        role: "assistant",
        content: textOfContent(message.content) || null,
        tool_calls: message.tool_calls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments),
          },
        })),
      };
    }
    return { role: message.role, content: message.content };
  });

  const payload: Record<string, unknown> = {
    model: body.model,
    messages: openaiMessages,
    stream,
    ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
    ...(body.top_p !== undefined ? { top_p: body.top_p } : {}),
    ...(body.max_tokens !== undefined ? { max_tokens: body.max_tokens } : {}),
  };
  if (Array.isArray(body.tools) && body.tools.length > 0 && format !== "custom") {
    payload.tools = body.tools.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
    payload.tool_choice = "auto";
  }
  if (stream) Object.assign(payload, { stream_options: { include_usage: true } });
  return {
    url: joinPath(provider.base_url, "/chat/completions", format),
    init: { method: "POST", headers, body: JSON.stringify(payload) },
  };
}

export interface NormalizedJson {
  choices: {
    message: {
      content: string;
      tool_calls?: NormalizedToolCall[];
    };
    finish_reason?: string;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; cached_tokens?: number };
  /**
   * Provider usage in the normalized billing shape (fresh input, cached input,
   * cache write, reasoning, reported cost). This is what the billing engine
   * reads; `usage` above is kept for OpenAI-shaped clients.
   */
  usageDetail?: NormalizedUsage;
}

/** How the provider's base URL influences usage adaptation (OpenRouter cost). */
export interface UsageContext {
  baseUrl?: string | null;
}

function safeParseToolArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export function normalizeJson(format: ApiFormat, payload: unknown, ctx?: UsageContext): NormalizedJson {
  const root = (payload ?? {}) as Record<string, unknown>;
  if (format === "anthropic") {
    const content = Array.isArray(root.content) ? root.content : [];
    const text = content
      .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
        ? ((part as { text: string }).text)
        : ""))
      .join("");
    const toolCalls: NormalizedToolCall[] = [];
    for (const part of content) {
      if (!part || typeof part !== "object") continue;
      const p = part as { type?: unknown; id?: unknown; name?: unknown; input?: unknown };
      if (p.type === "tool_use" && typeof p.name === "string") {
        toolCalls.push({
          id: typeof p.id === "string" ? p.id : `tool_${toolCalls.length + 1}`,
          name: p.name,
          arguments: safeParseToolArgs(p.input),
        });
      }
    }
    const usage = root.usage as
      | { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number }
      | undefined;
    return {
      choices: [
        {
          message: {
            content: text,
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
          },
          finish_reason: typeof root.stop_reason === "string" ? root.stop_reason : undefined,
        },
      ],
      usage: {
        prompt_tokens: usage?.input_tokens,
        completion_tokens: usage?.output_tokens,
        ...(typeof usage?.cache_read_input_tokens === "number"
          ? { cached_tokens: usage.cache_read_input_tokens }
          : {}),
      },
      usageDetail: adaptUsage(format, usage, ctx),
    };
  }
  if (format === "gemini") {
    const candidates = Array.isArray(root.candidates) ? root.candidates : [];
    const first = (candidates[0] ?? {}) as { content?: { parts?: unknown[] }; finishReason?: string };
    const parts = first.content?.parts ?? [];
    const text = parts
      .map((part) => {
        if (!part || typeof part !== "object") return "";
        const p = part as { text?: unknown; thought?: unknown };
        if (p.thought === true) return "";
        return typeof p.text === "string" ? p.text : "";
      })
      .join("");
    const toolCalls: NormalizedToolCall[] = [];
    for (const part of parts) {
      if (!part || typeof part !== "object") continue;
      const fc = (part as { functionCall?: { name?: unknown; args?: unknown } }).functionCall;
      if (fc && typeof fc.name === "string") {
        toolCalls.push({
          id: `gemini_call_${toolCalls.length + 1}`,
          name: fc.name,
          arguments: safeParseToolArgs(fc.args),
        });
      }
    }
    const usage = root.usageMetadata as
      | { promptTokenCount?: number; candidatesTokenCount?: number; cachedContentTokenCount?: number }
      | undefined;
    return {
      choices: [
        {
          message: {
            content: text,
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
          },
          finish_reason: first.finishReason,
        },
      ],
      usage: {
        prompt_tokens: usage?.promptTokenCount,
        completion_tokens: usage?.candidatesTokenCount,
        ...(typeof usage?.cachedContentTokenCount === "number"
          ? { cached_tokens: usage.cachedContentTokenCount }
          : {}),
      },
      usageDetail: adaptUsage(format, usage, ctx),
    };
  }
  const choices = Array.isArray(root.choices) ? root.choices : [];
  const first = (choices[0] ?? {}) as {
    message?: {
      content?: unknown;
      tool_calls?: Array<{
        id?: unknown;
        function?: { name?: unknown; arguments?: unknown };
      }>;
    };
    finish_reason?: string;
  };
  const toolCalls: NormalizedToolCall[] = [];
  if (Array.isArray(first.message?.tool_calls)) {
    for (const tc of first.message!.tool_calls!) {
      if (typeof tc?.function?.name === "string") {
        toolCalls.push({
          id: typeof tc.id === "string" ? tc.id : `call_${toolCalls.length + 1}`,
          name: tc.function.name,
          arguments: safeParseToolArgs(tc.function.arguments),
        });
      }
    }
  }
  const usage = root.usage as OpenAICompatibleUsage | undefined;
  const cached = cachedTokensFromUsage(usage);
  return {
    choices: [
      {
        message: {
          content: textOfContent(first.message?.content),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: first.finish_reason,
      },
    ],
    usage: {
      prompt_tokens: usage?.prompt_tokens,
      completion_tokens: usage?.completion_tokens,
      ...(cached !== undefined ? { cached_tokens: cached } : {}),
    },
    usageDetail: adaptUsage(format, usage, ctx),
  };
}

export interface StreamStats {
  promptTokens?: number;
  completionTokens?: number;
  /** Normalized usage harvested from the stream (may be empty: `source: "none"`). */
  usage?: NormalizedUsage;
  /**
   * Prompt tokens the provider served from cache. Billed at 10% of the input
   * rate, so it must be harvested wherever the upstream reports it:
   * OpenAI `prompt_tokens_details.cached_tokens`,
   * Anthropic `cache_read_input_tokens`, OpenRouter `cache_read_input_tokens`.
   */
  cachedTokens?: number;
  textChars: number;
  streamError?: string;
  interrupted?: boolean;
}

const SECRET_TOKEN_RE =
  /(?:sk-(?:proj-|ant-|or-v1-|live-|test-)?|AIza|gsk_|xai-|hf_|r8_|glpat-)[A-Za-z0-9_\-]{8,}|Bearer\s+[A-Za-z0-9._\-]{12,}/gi;

export function scrubSecretText(text: string): string {
  return text.replace(SECRET_TOKEN_RE, "[redacted]");
}

interface OpenAICompatibleUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  cache_read_input_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  cache_creation_input_tokens?: number;
}

/**
 * Reads cached-prompt accounting out of any OpenAI-compatible usage object.
 * Cached prompt tokens are cheaper to serve, so they are billed at a fraction of
 * the input rate; a provider that reports them must never be billed at full price.
 */
function cachedTokensFromUsage(usage: OpenAICompatibleUsage | undefined): number | undefined {
  if (!usage) return undefined;
  for (const value of [usage.cache_read_input_tokens, usage.prompt_tokens_details?.cached_tokens]) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  }
  return undefined;
}

function extractStreamErrorMessage(parsed: Record<string, unknown>): string | null {
  const err = parsed.error;
  if (typeof err === "string" && err.trim()) return scrubSecretText(err.trim().slice(0, 300));
  if (err && typeof err === "object") {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim()) return scrubSecretText(msg.trim().slice(0, 300));
  }
  return null;
}

/**
 * Convert Anthropic/Gemini/custom SSE into OpenAI-compatible chunks and track
 * output size so the caller can record usage without storing message content.
 */
export function normalizeStream(
  format: ApiFormat,
  _upstream: ReadableStream<Uint8Array>,
  onDone: (stats: StreamStats) => void | Promise<void>,
): TransformStream<Uint8Array, Uint8Array> {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const stats: StreamStats = { textChars: 0 };
  let buffer = "";

  const emit = (controller: TransformStreamDefaultController<Uint8Array>, value: unknown) => {
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`));
  };

  const handleEvent = (controller: TransformStreamDefaultController<Uint8Array>, data: string) => {
    if (!data || data === "[DONE]") return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }

    // Surface mid-stream provider errors across all formats so the client never
    // silently displays an empty or truncated reply.
    if (parsed.type === "error" || parsed.error) {
      const errMsg = extractStreamErrorMessage(parsed) ?? "The upstream provider terminated the stream with an error.";
      stats.streamError = errMsg;
      if (format !== "openai") {
        emit(controller, { error: { message: errMsg } });
      }
      return;
    }

    if (format === "anthropic") {
      const type = parsed.type;
      if (type === "message_start") {
        const message = parsed.message as
          | { usage?: { input_tokens?: number; cache_read_input_tokens?: number } }
          | undefined;
        if (typeof message?.usage?.input_tokens === "number") {
          stats.promptTokens = message.usage.input_tokens;
        }
        if (typeof message?.usage?.cache_read_input_tokens === "number") {
          stats.cachedTokens = message.usage.cache_read_input_tokens;
        }
      } else if (type === "content_block_delta") {
        const delta = parsed.delta as { type?: string; text?: string; thinking?: string } | undefined;
        if (delta?.text) {
          stats.textChars += delta.text.length;
          emit(controller, { choices: [{ delta: { content: delta.text } }] });
        } else if (delta?.thinking) {
          emit(controller, { choices: [{ delta: { reasoning_content: delta.thinking } }] });
        }
      } else if (type === "message_delta") {
        const usage = parsed.usage as
          | { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number }
          | undefined;
        if (usage) {
          if (typeof usage.input_tokens === "number") stats.promptTokens = usage.input_tokens;
          if (typeof usage.output_tokens === "number") stats.completionTokens = usage.output_tokens;
          if (typeof usage.cache_read_input_tokens === "number") {
            stats.cachedTokens = usage.cache_read_input_tokens;
          }
        }
        const delta = parsed.delta as { stop_reason?: string } | undefined;
        emit(controller, { choices: [{ delta: {}, finish_reason: delta?.stop_reason ?? "stop" }] });
      }
      return;
    }
    if (format === "gemini") {
      const candidates = Array.isArray(parsed.candidates) ? parsed.candidates : [];
      const first = (candidates[0] ?? {}) as { content?: { parts?: unknown[] }; finishReason?: string };
      let text = "";
      let reasoning = "";
      for (const part of first.content?.parts ?? []) {
        if (!part || typeof part !== "object") continue;
        const p = part as { text?: unknown; thought?: unknown };
        if (typeof p.text === "string") {
          if (p.thought === true) reasoning += p.text;
          else text += p.text;
        }
      }
      if (text || reasoning) {
        stats.textChars += text.length;
        emit(controller, {
          choices: [
            {
              delta: {
                ...(text ? { content: text } : {}),
                ...(reasoning ? { reasoning_content: reasoning } : {}),
              },
            },
          ],
        });
      }
      const usage = parsed.usageMetadata as
        | { promptTokenCount?: number; candidatesTokenCount?: number; cachedContentTokenCount?: number }
        | undefined;
      if (usage) {
        stats.promptTokens = usage.promptTokenCount;
        stats.completionTokens = usage.candidatesTokenCount;
        if (typeof usage.cachedContentTokenCount === "number") stats.cachedTokens = usage.cachedContentTokenCount;
      }
      if (first.finishReason) emit(controller, { choices: [{ delta: {}, finish_reason: first.finishReason }] });
      return;
    }

    // OpenAI and custom OpenAI-compatible streams: scavenge usage and counts.
    const usage = parsed.usage as OpenAICompatibleUsage | undefined;
    if (usage) {
      if (typeof usage.prompt_tokens === "number" && usage.prompt_tokens > 0) {
        stats.promptTokens = usage.prompt_tokens;
      }
      if (typeof usage.completion_tokens === "number" && usage.completion_tokens > 0) {
        stats.completionTokens = usage.completion_tokens;
      }
      const cached = cachedTokensFromUsage(usage);
      if (cached !== undefined) stats.cachedTokens = cached;
    }
    const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
    const delta = (choices[0] as { delta?: { content?: unknown; reasoning_content?: unknown } } | undefined)?.delta;
    if (typeof delta?.content === "string") stats.textChars += delta.content.length;

    // For "custom" format, emit normalized OpenAI chunks when non-OpenAI-passthrough
    // payloads arrive (previously "custom" chunks were never enqueued at all!).
    if (format === "custom") {
      if (choices.length > 0 || usage) {
        emit(controller, parsed);
      } else if (typeof parsed.text === "string" && parsed.text) {
        stats.textChars += parsed.text.length;
        emit(controller, { choices: [{ delta: { content: parsed.text } }] });
      } else if (typeof parsed.content === "string" && parsed.content) {
        stats.textChars += parsed.content.length;
        emit(controller, { choices: [{ delta: { content: parsed.content } }] });
      }
    }
  };

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      // Some providers delimit SSE events with CRLF; accept both so a CRLF
      // stream is parsed instead of silently buffering until the end.
      let match = /\r?\n\r?\n/.exec(buffer);
      while (match) {
        const raw = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        for (const line of raw.split(/\r?\n/)) {
          if (line.startsWith("data:")) handleEvent(controller, line.slice(5).trim());
        }
        match = /\r?\n\r?\n/.exec(buffer);
      }
      if (format === "openai") controller.enqueue(chunk);
    },
    async flush(controller) {
      // Flush any trailing multi-byte UTF-8 sequence (e.g. Persian/emoji)
      buffer += decoder.decode();
      const tail = buffer.trim();
      if (tail) {
        for (const line of tail.split(/\r?\n/)) {
          if (line.startsWith("data:")) handleEvent(controller, line.slice(5).trim());
        }
      }
      if (format !== "openai") {
        if (!stats.streamError) {
          const usage = {
            ...(stats.promptTokens !== undefined ? { prompt_tokens: stats.promptTokens } : {}),
            ...(stats.completionTokens !== undefined ? { completion_tokens: stats.completionTokens } : {}),
          };
          emit(controller, { choices: [{ delta: {}, finish_reason: "stop" }], usage });
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      }
      await onDone(stats);
    },
  });
}

/**
 * Pipes an upstream SSE stream through `normalizeStream` while guaranteeing that
 * `onDone(stats)` runs **exactly once** even if the consumer cancels mid-stream
 * (e.g. Stop button / client disconnect) or the upstream stream errors mid-flight.
 * That lets server-side credit settlement charge only for tokens produced so far
 * and immediately release the remaining reservation.
 */
/**
 * What `onDone` may return: the settled billing result. `pipeNormalizedStream`
 * forwards it to the client in one terminal SSE event after the reply finished,
 * so the UI can show the exact charge ("−0.12") without a second round trip.
 */
export interface StreamSettlement {
  /** Credits actually charged for this stream (0 when released). */
  charged?: number;
  /** Remaining balance after settlement, when known. */
  balance?: number | null;
  /** "site" when credits were used, "byok" when the user's own key paid. */
  billingSource?: "site" | "byok";
  /** Whether the charge is based on provider-reported or estimated usage. */
  usageSource?: "actual" | "partial" | "estimated" | "none";
  /** settled | uncertain | released | pending */
  settlementStatus?: string;
}

/** How long the relay is silent before it sends a keep-alive comment to the browser. */
export const STREAM_HEARTBEAT_MS = 12_000;

export function pipeNormalizedStream(
  format: ApiFormat,
  upstream: ReadableStream<Uint8Array>,
  onDone: (stats: StreamStats) => void | Promise<void | StreamSettlement | null>,
  ctx?: UsageContext,
  channelOptions?: { buildMode?: boolean; startInFence?: boolean },
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const stats: StreamStats = { textChars: 0 };
  // B3: strict channel separation. The model's raw content mixes user-facing
  // prose, internal planning, and file fences. The filter keeps fences
  // byte-identical (the Studio extracts them) and drops planning/reasoning
  // prose BEFORE it leaves the edge, for every provider format. Billing still
  // counts RAW upstream chars — the provider charges for everything generated.
  const channelFilter = createChatChannelFilter({
    buildMode: channelOptions?.buildMode,
    startInFence: channelOptions?.startInFence,
  });
  let openAiDoneEmitted = false;
  // What the UPSTREAM said about how its answer ended. Remembered so that a stream which was simply cut (the
  // provider hung up, a network drop between the edge and the provider) is NOT given a made-up clean ending: the
  // browser must be able to tell "finished" from "stopped", and a real `length` / `max_tokens` finish reason must
  // not be overwritten by a later synthetic "stop".
  let upstreamFinish: string | null = null;
  let upstreamDone = false;
  // Provider-specific usage is adapted per event; a provider that never sends
  // a usage frame simply leaves the tracker empty (never a silent zero).
  const usageTracker = new StreamUsageTracker(format, ctx);
  let buffer = "";
  let settled = false;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  let settlement: StreamSettlement | null = null;
  let settlementEmitted = false;

  const finalize = async (interrupted: boolean) => {
    if (settled) return;
    settled = true;
    if (interrupted) stats.interrupted = true;
    stats.usage = usageTracker.snapshot();
    const result = await onDone({ ...stats });
    if (result && typeof result === "object") settlement = result;
  };

  /**
   * Terminal `event: billing` frame. OpenAI-shaped clients ignore an unknown
   * event name, and the charge travels *after* the reply is complete, so it can
   * never be mistaken for reply content.
   */
  const maybeEmitSettlement = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (settlementEmitted || !settlement) return;
    settlementEmitted = true;
    // Named SSE event *after* `data: [DONE]`: OpenAI-shaped consumers stop at
    // [DONE] and never mistake the charge for reply content, while the browser
    // client listens for `event: billing` explicitly.
    const payload = JSON.stringify({
      billing: {
        charged: settlement.charged ?? 0,
        balance: settlement.balance ?? null,
        source: settlement.billingSource ?? "site",
        usageSource: settlement.usageSource ?? null,
        settlementStatus: settlement.settlementStatus ?? null,
      },
    });
    controller.enqueue(encoder.encode(`event: billing\ndata: ${payload}\n\n`));
  };

  const emit = (controller: ReadableStreamDefaultController<Uint8Array>, value: unknown) => {
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`));
  };

  /**
   * B3 (openai/custom-compatible): re-emit each SSE block with the content
   * channel filtered, preserving id/model/created/usage/finish_reason/tool_calls
   * and any non-data lines (event:/id:/retry:/comments). Previously the openai
   * path was a RAW passthrough, so planning prose leaked straight to the bubble.
   */
  const transformOpenAiBlock = (controller: ReadableStreamDefaultController<Uint8Array>, raw: string) => {
    const out: string[] = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line.startsWith("data:")) {
        if (line) out.push(line);
        continue;
      }
      const data = line.slice(5).trim();
      if (!data) continue;
      if (data === "[DONE]") {
        const tail = channelFilter.flush();
        if (tail) out.push(`data: ${JSON.stringify({ choices: [{ delta: { content: tail } }] })}`);
        out.push("data: [DONE]");
        openAiDoneEmitted = true;
        upstreamDone = true;
        continue;
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(data) as Record<string, unknown>;
      } catch {
        out.push(line); // forward unparseable frames verbatim
        continue;
      }
      usageTracker.observe(format, parsed);
      if (parsed.type === "error" || parsed.error) {
        const errMsg = extractStreamErrorMessage(parsed) ?? "The upstream provider terminated the stream with an error.";
        stats.streamError = errMsg;
        out.push(`data: ${JSON.stringify({ error: { message: errMsg } })}`);
        continue;
      }
      const usage = parsed.usage as OpenAICompatibleUsage | undefined;
      if (usage) {
        if (typeof usage.prompt_tokens === "number" && usage.prompt_tokens > 0) stats.promptTokens = usage.prompt_tokens;
        if (typeof usage.completion_tokens === "number" && usage.completion_tokens > 0) stats.completionTokens = usage.completion_tokens;
        const cached = cachedTokensFromUsage(usage);
        if (cached !== undefined) stats.cachedTokens = cached;
      }
      const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
      const finishReason = (choices[0] as { finish_reason?: unknown } | undefined)?.finish_reason;
      if (typeof finishReason === "string" && finishReason) upstreamFinish = finishReason;
      const delta = (choices[0] as { delta?: { content?: unknown; reasoning_content?: unknown } } | undefined)?.delta;
      if (delta && typeof delta.content === "string") {
        stats.textChars += delta.content.length; // RAW chars for billing
        delta.content = channelFilter.push(delta.content);
      }
      if (delta && typeof delta.reasoning_content === "string") {
        stats.textChars += delta.reasoning_content.length;
      }
      out.push(`data: ${JSON.stringify(parsed)}`);
    }
    if (out.length > 0) controller.enqueue(encoder.encode(out.join("\n") + "\n\n"));
  };

  const handleEvent = (controller: ReadableStreamDefaultController<Uint8Array>, data: string) => {
    if (!data || data === "[DONE]") return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    usageTracker.observe(format, parsed);

    if (parsed.type === "error" || parsed.error) {
      const errMsg = extractStreamErrorMessage(parsed) ?? "The upstream provider terminated the stream with an error.";
      stats.streamError = errMsg;
      if (format !== "openai") {
        emit(controller, { error: { message: errMsg } });
      }
      return;
    }

    if (format === "anthropic") {
      const type = parsed.type;
      if (type === "message_start") {
        const message = parsed.message as
          | { usage?: { input_tokens?: number; cache_read_input_tokens?: number } }
          | undefined;
        if (typeof message?.usage?.input_tokens === "number") {
          stats.promptTokens = message.usage.input_tokens;
        }
        if (typeof message?.usage?.cache_read_input_tokens === "number") {
          stats.cachedTokens = message.usage.cache_read_input_tokens;
        }
      } else if (type === "content_block_delta") {
        const delta = parsed.delta as { type?: string; text?: string; thinking?: string } | undefined;
        if (delta?.text) {
          stats.textChars += delta.text.length;
          const filtered = channelFilter.push(delta.text);
          if (filtered) emit(controller, { choices: [{ delta: { content: filtered } }] });
        } else if (delta?.thinking) {
          stats.textChars += delta.thinking.length;
          emit(controller, { choices: [{ delta: { reasoning_content: delta.thinking } }] });
        }
      } else if (type === "message_delta") {
        const usage = parsed.usage as
          | { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number }
          | undefined;
        if (usage) {
          if (typeof usage.input_tokens === "number") stats.promptTokens = usage.input_tokens;
          if (typeof usage.output_tokens === "number") stats.completionTokens = usage.output_tokens;
          if (typeof usage.cache_read_input_tokens === "number") {
            stats.cachedTokens = usage.cache_read_input_tokens;
          }
        }
        const delta = parsed.delta as { stop_reason?: string } | undefined;
        upstreamFinish = delta?.stop_reason ?? "stop";
        emit(controller, { choices: [{ delta: {}, finish_reason: upstreamFinish }] });
      } else if (type === "message_stop") {
        upstreamDone = true;
      }
      return;
    }

    if (format === "gemini") {
      const candidates = Array.isArray(parsed.candidates) ? parsed.candidates : [];
      const first = (candidates[0] ?? {}) as { content?: { parts?: unknown[] }; finishReason?: string };
      let text = "";
      let reasoning = "";
      for (const part of first.content?.parts ?? []) {
        if (!part || typeof part !== "object") continue;
        const p = part as { text?: unknown; thought?: unknown };
        if (typeof p.text === "string") {
          if (p.thought === true) reasoning += p.text;
          else text += p.text;
        }
      }
      if (text || reasoning) {
        stats.textChars += text.length + reasoning.length;
        const filteredText = text ? channelFilter.push(text) : "";
        emit(controller, {
          choices: [
            {
              delta: {
                ...(filteredText ? { content: filteredText } : {}),
                ...(reasoning ? { reasoning_content: reasoning } : {}),
              },
            },
          ],
        });
      }
      const usage = parsed.usageMetadata as
        | { promptTokenCount?: number; candidatesTokenCount?: number; cachedContentTokenCount?: number }
        | undefined;
      if (usage) {
        stats.promptTokens = usage.promptTokenCount;
        stats.completionTokens = usage.candidatesTokenCount;
        if (typeof usage.cachedContentTokenCount === "number") stats.cachedTokens = usage.cachedContentTokenCount;
      }
      if (first.finishReason) {
        upstreamFinish = first.finishReason;
        emit(controller, { choices: [{ delta: {}, finish_reason: first.finishReason }] });
      }
      return;
    }

    const usage = parsed.usage as OpenAICompatibleUsage | undefined;
    if (usage) {
      if (typeof usage.prompt_tokens === "number" && usage.prompt_tokens > 0) {
        stats.promptTokens = usage.prompt_tokens;
      }
      if (typeof usage.completion_tokens === "number" && usage.completion_tokens > 0) {
        stats.completionTokens = usage.completion_tokens;
      }
      const cached = cachedTokensFromUsage(usage);
      if (cached !== undefined) stats.cachedTokens = cached;
    }
    const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
    const delta = (choices[0] as { delta?: { content?: unknown; reasoning_content?: unknown } } | undefined)?.delta;
    if (typeof delta?.content === "string") stats.textChars += delta.content.length;
    if (typeof delta?.reasoning_content === "string") stats.textChars += delta.reasoning_content.length;

    if (format === "custom") {
      if (choices.length > 0 || usage) {
        if (delta && typeof delta.content === "string") {
          delta.content = channelFilter.push(delta.content);
        }
        emit(controller, parsed);
      } else if (typeof parsed.text === "string" && parsed.text) {
        stats.textChars += parsed.text.length;
        const filtered = channelFilter.push(parsed.text);
        if (filtered) emit(controller, { choices: [{ delta: { content: filtered } }] });
      } else if (typeof parsed.content === "string" && parsed.content) {
        stats.textChars += parsed.content.length;
        const filtered = channelFilter.push(parsed.content);
        if (filtered) emit(controller, { choices: [{ delta: { content: filtered } }] });
      }
    }
  };

  let cancelled = false;
  let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  /**
   * The next chunk from the upstream. While it takes long (a reasoning model thinking, a provider queueing) a
   * comment line is sent every few seconds: every SSE client ignores it, but proxies and the browser's own
   * "nothing for 90 seconds" watchdog see that the connection is alive.
   */
  const nextChunk = async (controller: ReadableStreamDefaultController<Uint8Array>): Promise<ReadableStreamReadResult<Uint8Array>> => {
    if (!pendingRead) pendingRead = reader!.read();
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const beat = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), STREAM_HEARTBEAT_MS);
      });
      const result = await Promise.race([pendingRead, beat]);
      if (timer !== undefined) clearTimeout(timer);
      if (result) {
        pendingRead = null;
        return result;
      }
      if (cancelled) return { done: true, value: undefined };
      try {
        controller.enqueue(encoder.encode(": keepalive\n\n"));
      } catch {
        // The consumer went away between the check and the write.
        return { done: true, value: undefined };
      }
    }
  };

  return new ReadableStream<Uint8Array>({
    start() {
      reader = upstream.getReader();
    },
    async pull(controller) {
      if (!reader) {
        controller.close();
        await finalize(false);
        return;
      }
      try {
        // Read until we produce output (the queue fills) or the upstream ends.
        // A chunk that yields NO downstream bytes (Anthropic message_start /
        // ping / content_block_stop, or a fully-suppressed planning delta) must
        // not stall the stream: keep reading the next chunk immediately instead
        // of returning empty and waiting for a pull that never comes.
        while (controller.desiredSize !== null && controller.desiredSize > 0) {
          const { done, value } = await nextChunk(controller);
          if (done) {
            buffer += decoder.decode();
            const tail = buffer.trim();
            if (tail) {
              if (format === "openai") {
                transformOpenAiBlock(controller, tail);
              } else {
                for (const line of tail.split(/\r?\n/)) {
                  if (line.startsWith("data:")) handleEvent(controller, line.slice(5).trim());
                }
              }
            }
            // Release any held legitimate prose before the terminal markers.
            const flushed = channelFilter.flush();
            if (flushed) emit(controller, { choices: [{ delta: { content: flushed } }] });
            // A "custom" gateway has no ending of its own to wait for. For the known formats the upstream either said
            // it was finished or it did not: only then is a [DONE] / "stop" sent on. A stream that was cut stays cut.
            const knownEnding = format === "custom" || upstreamDone || upstreamFinish !== null || Boolean(stats.streamError);
            if (format === "openai") {
              if (!openAiDoneEmitted && knownEnding) controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            } else {
              if (!stats.streamError) {
                const usage = {
                  ...(stats.promptTokens !== undefined ? { prompt_tokens: stats.promptTokens } : {}),
                  ...(stats.completionTokens !== undefined ? { completion_tokens: stats.completionTokens } : {}),
                };
                // The real finish reason (`max_tokens`, `MAX_TOKENS`, ...) was already sent: do not overwrite it.
                const needsStop = upstreamFinish === null && knownEnding;
                emit(controller, { choices: [{ delta: {}, ...(needsStop ? { finish_reason: "stop" } : {}) }], usage });
              }
              if (knownEnding) controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            }
            await finalize(Boolean(stats.streamError));
            maybeEmitSettlement(controller);
            controller.close();
            return;
          }
          if (value) {
            buffer += decoder.decode(value, { stream: true });
            let match = /\r?\n\r?\n/.exec(buffer);
            while (match) {
              const raw = buffer.slice(0, match.index);
              buffer = buffer.slice(match.index + match[0].length);
              if (format === "openai") {
                transformOpenAiBlock(controller, raw);
              } else {
                for (const line of raw.split(/\r?\n/)) {
                  if (line.startsWith("data:")) handleEvent(controller, line.slice(5).trim());
                }
              }
              match = /\r?\n\r?\n/.exec(buffer);
            }
          }
        }
      } catch (err) {
        await finalize(true);
        controller.error(err);
      }
    },
    async cancel(reason) {
      cancelled = true;
      try {
        await reader?.cancel(reason);
      } catch {
        // Ignore upstream cancel errors.
      }
      // `cancel` has no controller: the consumer is gone, so the settlement is
      // recorded on the server (ledger/usage) and simply not delivered.
      await finalize(true);
    },
  });
}
