// API route chat; change request/response handling here; shared auth/validation is in _lib.
import { handleServerChat, type ChatEnv } from "./_lib/serverChat";
import { cloudflareContext } from "./_lib/background";

/** Cloudflare Pages Function: POST /api/chat (server models, streamed). */
export async function onRequest(context: { request: Request; env: ChatEnv; waitUntil?: (task: Promise<unknown>) => void }): Promise<Response> {
  return handleServerChat(context.request, context.env ?? {}, cloudflareContext(context));
}
