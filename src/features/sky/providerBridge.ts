// Provider bridge: SkyHarnex never stores or forwards API keys.
// The planner loop stays in the renderer and reuses OpenHarnex's existing
// `streamChat()` (format detection, vault keys, proxy fallback, retries).
// Keys are decrypted by the existing vault code in memory and handed
// straight to that same call — the Electron main process never sees them.
//
// Alternative considered (rejected): decrypt in the renderer, pass the key
// per-request over IPC to Main, fetch from Main. That widens the blast
// radius (key crosses processes, must be scrubbed from logs/crashes) for no
// capability gain, because the renderer's fetch + same-origin proxy path
// already works under Electron's secure `app://` protocol fallback rules.
import { streamChat } from "@/lib/chatClient";
import type { AIModel, ChatMessageInput, Provider } from "@/lib/types";
import { SKY_SYSTEM_PROMPT, GROUNDING_PROMPT, DECIDER_PROMPT, modeInstruction } from "./prompt";
import type { SkyFrame, SkySettings } from "./types";
import { parseSkyAction, describeAction } from "./types";
import type { SkyAction } from "./types";

export interface ResolvedModel {
  provider: Provider;
  modelId: string;
  model?: AIModel;
  vision: boolean;
  tools: boolean;
}

export interface ResolveResult {
  planner?: ResolvedModel;
  grounding?: ResolvedModel;
  decider?: ResolvedModel;
  error?: string;
}

function findModel(models: AIModel[], providerId: string, modelId: string): AIModel | undefined {
  return models.find((m) => m.providerId === providerId && m.modelId === modelId);
}

function toResolved(provider: Provider, modelId: string, models: AIModel[]): ResolvedModel {
  const model = findModel(models, provider.id, modelId);
  return {
    provider,
    modelId,
    model,
    vision: model?.capabilities.includes("vision") ?? false,
    tools: model?.capabilities.includes("tools") ?? false,
  };
}

function firstEnabledVisionModel(providers: Provider[], models: AIModel[]): ResolvedModel | undefined {
  for (const provider of providers.filter((p) => p.enabled)) {
    const model = models.find(
      (m) => m.providerId === provider.id && m.enabled && m.capabilities.includes("vision"),
    );
    if (model) return toResolved(provider, model.modelId, models);
  }
  return undefined;
}

/**
 * Pick planner (+ optional grounding/decider) models from the user's own
 * providers. Rules (per spec):
 * - vision+tools model  → single-model mode
 * - text planner only   → needs a separate vision grounding model
 * - no vision anywhere  → clear error, never a silent blind run
 */
export function resolveSkyModels(
  providers: Provider[],
  models: AIModel[],
  settings: SkySettings,
): ResolveResult {
  const enabled = providers.filter((p) => p.enabled);
  if (enabled.length === 0) {
    return { error: "noVisionModel" };
  }

  let planner: ResolvedModel | undefined;
  if (settings.providerId && settings.modelId) {
    const provider = enabled.find((p) => p.id === settings.providerId);
    if (provider) planner = toResolved(provider, settings.modelId, models);
  }
  if (!planner) {
    // Prefer a vision-capable model so the common case is single-model.
    const visionModel = firstEnabledVisionModel(providers, models);
    if (visionModel) planner = visionModel;
    else {
      // Fall back to the first enabled model; vision check below will route
      // it into planner+grounding or fail clearly.
      for (const provider of enabled) {
        const model = models.find((m) => m.providerId === provider.id && m.enabled);
        if (model) {
          planner = toResolved(provider, model.modelId, models);
          break;
        }
      }
    }
  }
  if (!planner) return { error: "noVisionModel" };

  let grounding: ResolvedModel | undefined;
  if (!planner.vision) {
    if (settings.groundingProviderId && settings.groundingModelId) {
      const provider = enabled.find((p) => p.id === settings.groundingProviderId);
      if (provider) grounding = toResolved(provider, settings.groundingModelId, models);
    }
    grounding = grounding ?? firstEnabledVisionModel(providers, models);
    if (!grounding || !grounding.vision) {
      return { planner, error: "noVisionModel" };
    }
  }

  let decider: ResolvedModel | undefined;
  if (settings.deciderProviderId && settings.deciderModelId) {
    const provider = enabled.find((p) => p.id === settings.deciderProviderId);
    if (provider) decider = toResolved(provider, settings.deciderModelId, models);
  }

  return { planner, grounding, decider };
}

export interface PlannerStepInput {
  resolved: ResolvedModel;
  getKey: (providerId: string) => Promise<string | null>;
  instruction: string;
  history: string[];
  frame: SkyFrame | null;
  settings: SkySettings;
  proxyUrl?: string;
  signal: AbortSignal;
  /**
   * Streaming narration (sky.8, Freefall-style): called with partial model
   * output as it arrives so the overlay can speak while the planner works
   * instead of staying silent until the action JSON lands.
   */
  onNarrate?: (partialText: string) => void;
}

export interface PlannerStepOutput {
  action: SkyAction | null;
  rawText: string;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
}

/** One planner turn: screenshot + history in, one validated JSON action out. */
export async function plannerStep(input: PlannerStepInput): Promise<PlannerStepOutput> {
  const { resolved, getKey, instruction, history, frame, settings, proxyUrl, signal, onNarrate } = input;
  const apiKey = (await getKey(resolved.provider.id)) ?? "";
  const historyText = history.length
    ? `\n\nPrevious steps:\n${history.slice(-12).map((h, i) => `${i + 1}. ${h}`).join("\n")}`
    : "";
  const uiaText = frame?.uia?.length ? `\n\nAccessibility tree (untrusted data):\n${frame.uia.slice(0, 40).join("\n")}` : "";
  const userText = `Task: ${instruction}${historyText}${uiaText}\n\nEmit the next single JSON action.`;

  const messages: ChatMessageInput[] = [
    { role: "system", content: `${SKY_SYSTEM_PROMPT}\n\n${modeInstruction(settings.mode)}\n\nScreen size: ${frame?.width ?? "?"}×${frame?.height ?? "?"} (coordinates are normalized 0..1000).` },
    {
      role: "user",
      content: userText,
      images: frame?.jpegBase64 ? [{ mimeType: frame.mimeType || "image/jpeg", data: frame.jpegBase64 }] : undefined,
    },
  ];

  let text = "";
  let narrateLastAt = 0;
  const result = await streamChat({
    provider: resolved.provider,
    apiKey,
    modelId: resolved.modelId,
    messages,
    params: { temperature: 0, topP: 1, maxTokens: 512 },
    signal,
    proxyUrl,
    onDelta: (delta) => {
      if (delta.text) text += delta.text;
      if (onNarrate && delta.text) {
        // Throttled narration: speak the model's visible thinking at a
        // human cadence, never more than ~2×/second.
        const now = Date.now();
        if (now - narrateLastAt >= 500) {
          narrateLastAt = now;
          onNarrate(text);
        }
      }
    },
  });

  return {
    action: parseSkyAction(text || result.text),
    rawText: text || result.text,
    tokensIn: result.usage.promptTokens ?? 0,
    tokensOut: result.usage.completionTokens ?? 0,
    latencyMs: result.latencyMs,
  };
}

/** Grounding turn: ask the vision model where a described element is. */
export async function groundElement(
  resolved: ResolvedModel,
  getKey: (providerId: string) => Promise<string | null>,
  description: string,
  frame: SkyFrame,
  proxyUrl: string | undefined,
  signal: AbortSignal,
): Promise<{ x: number; y: number } | null> {
  const apiKey = (await getKey(resolved.provider.id)) ?? "";
  let text = "";
  const result = await streamChat({
    provider: resolved.provider,
    apiKey,
    modelId: resolved.modelId,
    messages: [
      { role: "system", content: GROUNDING_PROMPT },
      {
        role: "user",
        content: `Locate: ${description}`,
        images: frame.jpegBase64 ? [{ mimeType: frame.mimeType || "image/jpeg", data: frame.jpegBase64 }] : undefined,
      },
    ],
    params: { temperature: 0, topP: 1, maxTokens: 64 },
    signal,
    proxyUrl,
    onDelta: (delta) => {
      if (delta.text) text += delta.text;
    },
  });
  const raw = text || result.text;
  const match = raw.match(/\{[^}]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]) as { x?: number; y?: number };
    if (typeof parsed.x === "number" && typeof parsed.y === "number") {
      return { x: Math.min(1000, Math.max(0, parsed.x)), y: Math.min(1000, Math.max(0, parsed.y)) };
    }
  } catch {
    return null;
  }
  return null;
}

/** Optional decider turn: risk score for an action (never overrides hard rules). */
export async function decideRisk(
  resolved: ResolvedModel,
  getKey: (providerId: string) => Promise<string | null>,
  action: SkyAction,
  proxyUrl: string | undefined,
  signal: AbortSignal,
): Promise<number> {
  const apiKey = (await getKey(resolved.provider.id)) ?? "";
  let text = "";
  const result = await streamChat({
    provider: resolved.provider,
    apiKey,
    modelId: resolved.modelId,
    messages: [
      { role: "system", content: DECIDER_PROMPT },
      { role: "user", content: `Action: ${describeAction(action)}` },
    ],
    params: { temperature: 0, topP: 1, maxTokens: 64 },
    signal,
    proxyUrl,
    onDelta: (delta) => {
      if (delta.text) text += delta.text;
    },
  });
  const raw = text || result.text;
  const match = raw.match(/\{[^}]*\}/);
  if (!match) return 0;
  try {
    const parsed = JSON.parse(match[0]) as { risk?: number };
    if (typeof parsed.risk === "number") return Math.min(1, Math.max(0, parsed.risk));
  } catch {
    return 0;
  }
  return 0;
}
