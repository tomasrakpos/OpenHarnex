// Vercel Edge catch-all adapter for `/api/*` so deployments on Vercel run the
// exact same Web-Standard API & SSE proxy handlers as Cloudflare Pages and Vite.
import { handleCoarena, type CoarenaProxyEnv } from "../functions/api/coarenaHandler";
import { handleProxy, type ProxyEnv } from "../functions/api/proxy";
import { handleAuth, type AuthRouteEnv } from "../functions/api/_lib/authHandlers";
import { handleSession, handleConfig } from "../functions/api/_lib/sessionHandlers";
import { handleModels } from "../functions/api/_lib/modelsHandler";
import { handleServerChat, type ChatEnv } from "../functions/api/_lib/serverChat";
import { handleAdmin, type AdminEnv } from "../functions/api/_lib/adminHandlers";
import { handleTokens } from "../functions/api/_lib/tokenHandlers";
import { handleUserProviders, type UserProviderEnv } from "../functions/api/_lib/userProviders";
import { handleRouters, type RoutersEnv } from "../functions/api/_lib/routersHandler";
import { handleConversations, type ConversationsEnv } from "../functions/api/_lib/conversationsHandler";
import { handlePreviewIntent, type PreviewIntentEnv } from "../functions/api/preview-intent";
import { handleProviderInspect } from "../functions/api/provider-inspect";
import { handleHealth } from "../functions/api/_lib/healthHandler";
import { flushBackground, platformWaitUntil, type HandlerContext } from "../functions/api/_lib/background";

export const config = {
  runtime: "edge",
};

type EdgeEnv = ProxyEnv &
  CoarenaProxyEnv &
  AuthRouteEnv &
  ChatEnv &
  AdminEnv &
  UserProviderEnv &
  RoutersEnv &
  ConversationsEnv &
  PreviewIntentEnv;

function readEnv(): EdgeEnv {
  const raw = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  return raw as unknown as EdgeEnv;
}

function route(pathname: string, request: Request, env: EdgeEnv, ctx: HandlerContext): Promise<Response> {
  if (pathname === "/api/health") return handleHealth(request, env);
  if (pathname === "/api/proxy") return handleProxy(request, env);
  if (pathname === "/api/provider-inspect") return handleProviderInspect(request, env);
  if (pathname === "/api/preview-intent") return handlePreviewIntent(request, env);
  if (pathname === "/api/coarena" || pathname.startsWith("/api/coarena/")) return handleCoarena(request, env, ctx);
  if (pathname === "/api/auth" || pathname.startsWith("/api/auth/")) return handleAuth(request, env);
  if (pathname === "/api/session") return handleSession(request, env, ctx);
  if (pathname === "/api/config") return handleConfig(request, env, ctx);
  if (pathname === "/api/models") return handleModels(request, env);
  if (pathname === "/api/chat") return handleServerChat(request, env, ctx);
  if (pathname === "/api/tokens" || pathname.startsWith("/api/tokens/")) return handleTokens(request, env, ctx);
  if (pathname === "/api/user-providers" || pathname.startsWith("/api/user-providers/")) {
    return handleUserProviders(request, env, ctx);
  }
  if (pathname === "/api/routers" || pathname.startsWith("/api/routers/")) return handleRouters(request, env, ctx);
  if (pathname === "/api/conversations" || pathname.startsWith("/api/conversations/")) {
    return handleConversations(request, env, ctx);
  }
  if (pathname === "/api/admin" || pathname.startsWith("/api/admin/")) return handleAdmin(request, env, ctx);

  return Promise.resolve(
    new Response(JSON.stringify({ error: { message: "Not found", status: 404 } }), {
      status: 404,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    }),
  );
}

export default async function handler(request: Request): Promise<Response> {
  const env = readEnv();
  const pathname = new URL(request.url).pathname;
  // Best-effort database writes are handed to Vercel's waitUntil so they are
  // not cancelled when the response is returned.
  const ctx: HandlerContext = { waitUntil: platformWaitUntil() };
  const response = await route(pathname, request, env, ctx);

  if (!ctx.waitUntil) {
    // No platform hook on this runtime: give the queued writes a bounded
    // chance to finish before the function is torn down. Streaming replies are
    // exempt — their settlement runs inside the stream itself.
    const streaming = (response.headers.get("content-type") ?? "").includes("text/event-stream");
    if (!streaming) await flushBackground(3_000);
  }
  return response;
}
