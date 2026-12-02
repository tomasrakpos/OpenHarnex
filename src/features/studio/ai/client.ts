// Harnex Studio — model access for AI element editing.
//
// Reuses the platform's existing model plumbing (no new API surface):
//  • site models / server routers → streamServerChat (credit-metered, server-side keys)
//  • BYOK providers               → streamChat with the user's vault keys + key rotation
// Local (client-side) routers are not supported here yet; the UI says so.

import { streamChat } from "@/lib/chatClient";
import { getProviderKey } from "@/db/vault";
import { getProviderKeyCandidates, MAX_KEY_ATTEMPTS, canRotateKey } from "@/lib/keyPool";
import { buildModelRoutes, orderRoutes } from "@/lib/modelRoutes";
import { streamServerChat } from "@/lib/serverChat";
import { resolveTarget, useChatsStore } from "@/stores/chats";
import { DEMO_PROVIDER_ID, SERVER_PROVIDER_ID } from "@/stores/catalog";
import { useProvidersStore } from "@/stores/providers";
import { buildCombinedRouters, isRouterSelectionId, useRoutersStore } from "@/stores/routers";
import { useSettingsStore } from "@/stores/settings";
import type { Chat, ChatMessageInput, ErrorKind, Provider } from "@/lib/types";

export interface StudioModelChoice {
  providerId: string;
  modelId: string;
}

export function selectionFromComposerId(id: string, models: { id: string; providerId: string }[]): StudioModelChoice | null {
  if (!id) return null;
  if (isRouterSelectionId(id)) return { providerId: "router", modelId: id };
  const row = models.find((m) => m.id === id);
  return row ? { providerId: row.providerId, modelId: row.id } : null;
}

/** The active chat's model, used as the default Studio AI model. */
export function defaultModelChoice(): StudioModelChoice | null {
  const { chats, activeChatId } = useChatsStore.getState() as unknown as { chats: Chat[]; activeChatId: string | null };
  const chat = chats.find((c) => c.id === activeChatId);
  if (chat?.modelId) return { providerId: chat.providerId ?? "", modelId: chat.modelId };
  return null;
}

export async function runStudioCompletion(options: {
  choice: StudioModelChoice | null;
  system: string;
  user: string;
  signal: AbortSignal;
  onDelta?: (text: string) => void;
}): Promise<string> {
  const settings = useSettingsStore.getState().settings;
  const virtualChat = {
    id: "studio",
    title: "Harnex Studio",
    systemPrompt: "",
    pinned: false,
    providerId: options.choice?.providerId,
    modelId: options.choice?.modelId,
    params: { temperature: 0.2, topP: 1, maxTokens: Math.max(2048, Math.min(8192, settings.maxTokens || 4096)) },
    currentLeafId: null,
    createdAt: 0,
    updatedAt: 0,
  } satisfies Chat;
  const target = resolveTarget(virtualChat);
  if ("error" in target) throw new Error(target.error);
  let { provider } = target;
  const { model } = target;
  if (provider.id === DEMO_PROVIDER_ID) throw new Error("studio.ai.demoUnsupported");
  let forcedKeys: string[] | null = null;
  // Local dev without a database: the site model resolves to the dev-admin provider + keys.
  if (provider.id === SERVER_PROVIDER_ID && import.meta.env.DEV) {
    const { devChatTarget } = await import("@/lib/devAdminMock");
    const dev = await devChatTarget(model.modelId, model.id);
    if (dev) {
      provider = dev.provider as Provider;
      forcedKeys = dev.apiKeys.length ? dev.apiKeys : [dev.apiKey];
    }
  }
  const messages: ChatMessageInput[] = [
    { role: "system", content: options.system },
    { role: "user", content: options.user },
  ];
  let text = "";
  const onDelta = (delta: { text?: string }) => {
    if (!delta.text) return;
    text += delta.text;
    options.onDelta?.(text);
  };

  // Server routers and site models go through the metered server endpoint.
  if (provider.id === "router") {
    const routers = useRoutersStore.getState();
    const combined = buildCombinedRouters(
      routers.publicRouters,
      routers.localRouters,
      useProvidersStore.getState().providers,
      useProvidersStore.getState().models,
    );
    const router = combined.find((r) => r.selectionId === model.id);
    if (!router || router.source !== "server") {
      throw new Error("studio.ai.routerUnsupported");
    }
    const result = await streamServerChat({
      modelId: router.id,
      messages,
      params: virtualChat.params,
      skillMode: "chat",
      signal: options.signal,
      onDelta,
    });
    return result.text || text;
  }

  if (provider.id === SERVER_PROVIDER_ID) {
    const result = await streamServerChat({
      modelId: model.modelId,
      messages,
      params: virtualChat.params,
      skillMode: "chat",
      signal: options.signal,
      onDelta,
    });
    return result.text || text;
  }

  // BYOK: same route + key rotation strategy as chat, without persisting anything.
  const routes = forcedKeys
    ? [{ provider, model }]
    : orderRoutes(buildModelRoutes(model, useProvidersStore.getState().providers, useProvidersStore.getState().models));
  if (routes.length === 0) routes.push({ provider, model });
  let lastError: unknown = null;
  for (const route of routes.slice(0, 3)) {
    let stored = "";
    if (!forcedKeys && !route.provider.managed) stored = (await getProviderKey(route.provider.id)) ?? "";
    const candidates = forcedKeys ?? getProviderKeyCandidates(route.provider, stored);
    const keys = candidates.length ? candidates : stored ? [stored] : [""];
    if (route.provider.auth.header && !keys[0]) {
      lastError = new Error("error.noKey");
      continue;
    }
    for (let k = 0; k < Math.min(keys.length, MAX_KEY_ATTEMPTS); k++) {
      text = "";
      try {
        const result = await streamChat({
          provider: route.provider,
          apiKey: keys[k]!,
          modelId: route.model.modelId,
          messages,
          params: virtualChat.params,
          signal: options.signal,
          proxyUrl: settings.proxyUrl || undefined,
          onDelta,
        });
        return result.text || text;
      } catch (error) {
        lastError = error;
        if (options.signal.aborted) throw error;
        const kind = (error as { kind?: ErrorKind }).kind;
        if (text || !canRotateKey(kind)) break;
      }
    }
    if (text) break;
  }
  throw lastError ?? new Error("error.generic");
}
