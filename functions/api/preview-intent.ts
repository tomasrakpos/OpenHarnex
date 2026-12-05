// POST /api/preview-intent — Server-side skill classification & preview intent endpoint.
// Evaluates which category (`website`, `game`, `chat`, `deep_thinking`, `other`) applies
// via the fast LLM classifier (with safe fallback to `chat`) and returns the targeted
// skill selection and Mode A system prompt for direct browser-BYOK flows.

import {
  resolveSkillExecution,
  skillResponseHeaders,
  normalizeSkillMode,
  type SkillChatMessage,
  type SkillRuntimeEnv,
} from "./_lib/skills";
import { apiHeaders, clientIp, jsonError, readJsonBody, rejectedOrigin, type SecurityEnv } from "./security";
import { enforceRateLimit } from "./_lib/rateLimit";
import { bearerCredential, looksLikeApiToken } from "./_lib/apiTokens";
import { supabaseConfigured, verifyAccessToken, type SupabaseEnv } from "./_lib/supabase";

export type PreviewIntentEnv = SecurityEnv & SkillRuntimeEnv & SupabaseEnv;

/**
 * When accounts are enabled, only signed-in callers may spend the server's
 * classifier credentials. Anonymous callers still get a result, computed by
 * the deterministic (no-LLM) classifier path, so the feature keeps working.
 * Self-hosted deployments without Supabase keep the previous behaviour.
 */
async function classifierEnvFor(request: Request, env: PreviewIntentEnv): Promise<PreviewIntentEnv> {
  if (!supabaseConfigured(env)) return env;
  if (!env.SKILL_CLASSIFIER_API_KEY) return env;
  // A personal API token is not a session and is not accepted here; it is also
  // never forwarded to Supabase Auth.
  if (looksLikeApiToken(bearerCredential(request))) return { ...env, SKILL_CLASSIFIER_API_KEY: undefined, SKILL_CLASSIFIER_BASE_URL: undefined };
  const user = await verifyAccessToken(request, env);
  if (user) return env;
  return { ...env, SKILL_CLASSIFIER_API_KEY: undefined, SKILL_CLASSIFIER_BASE_URL: undefined };
}

function sanitizeMessages(raw: unknown): SkillChatMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: SkillChatMessage[] = [];
  for (const item of raw.slice(-20)) {
    if (!item || typeof item !== "object") continue;
    const obj = item as { role?: unknown; content?: unknown };
    const role = typeof obj.role === "string" ? obj.role.trim() : "";
    if (role !== "user" && role !== "assistant" && role !== "system") continue;
    if (typeof obj.content === "string") {
      out.push({ role, content: obj.content.slice(0, 12_000) });
    } else if (Array.isArray(obj.content)) {
      out.push({ role, content: obj.content });
    }
  }
  return out;
}

export async function handlePreviewIntent(request: Request, env: PreviewIntentEnv = {}): Promise<Response> {
  if (request.method === "OPTIONS") {
    if (rejectedOrigin(request, env)) return jsonError(request, env, 403, "Origin not allowed.");
    return new Response(null, { status: 204, headers: apiHeaders(request, env) });
  }
  if (rejectedOrigin(request, env)) return jsonError(request, env, 403, "Origin not allowed.");
  if (request.method !== "POST") return jsonError(request, env, 405, "Method not allowed.");

  const limited = await enforceRateLimit(request, env, "preview-intent", clientIp(request, env), 60, 60_000, "Too many requests.");
  if (limited) return limited;

  const parsed = await readJsonBody(request);
  if (!parsed.ok) {
    return jsonError(request, env, parsed.reason === "too-large" ? 413 : 400, "Invalid request body.");
  }

  const payload = parsed.value as {
    messages?: unknown;
    hasProject?: unknown;
    skillMode?: unknown;
    providerFormat?: unknown;
    model?: unknown;
  };
  const messages = sanitizeMessages(payload?.messages);
  const skillMode = normalizeSkillMode(payload?.skillMode);
  const providerFormat =
    typeof payload?.providerFormat === "string" ? payload.providerFormat : undefined;
  const model = typeof payload?.model === "string" ? payload.model : undefined;

  const effectiveEnv = await classifierEnvFor(request, env);
  const resolved = await resolveSkillExecution({
    messages,
    hasProject: payload?.hasProject === true,
    skillMode,
    env: effectiveEnv,
    requestUrl: request.url,
    providerFormat,
    model,
  });

  const headers = apiHeaders(request, env, {
    "Content-Type": "application/json; charset=utf-8",
    ...skillResponseHeaders(resolved),
  });

  return new Response(
    JSON.stringify({
      category: resolved.classification.category,
      skillId: resolved.classification.category,
      source: resolved.classification.source,
      confidence: resolved.classification.confidence,
      needsPreview: resolved.needsPreview,
      previewCategory:
        resolved.classification.category === "game"
          ? "game"
          : resolved.classification.category === "website"
            ? "website"
            : "none",
      detectedEngine: resolved.selection.detectedEngine ?? null,
      matchedDesignBrand: resolved.selection.matchedDesignBrand ?? null,
      mode: resolved.selection.mode,
      selectedSkills: resolved.selection.selected.map((s) => s.id),
      totalTokens: resolved.selection.totalTokens,
      maxTokens: resolved.selection.maxTokens,
      systemPrompt: resolved.modeASystemPrompt,
    }),
    { status: 200, headers },
  );
}

export async function onRequest(context: {
  request: Request;
  env: PreviewIntentEnv;
}): Promise<Response> {
  return handlePreviewIntent(context.request, context.env ?? {});
}
