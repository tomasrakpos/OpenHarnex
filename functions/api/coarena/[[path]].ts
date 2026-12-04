// API route [[path]]; change request/response handling here; shared auth/validation is in _lib.
import { handleCoarena, type CoarenaProxyEnv } from "../coarenaHandler";

/** Cloudflare Pages Function: /api/coarena/* (chat, models, status). */
export async function onRequest(context: {
  request: Request;
  env: CoarenaProxyEnv;
  waitUntil?: (task: Promise<unknown>) => void;
}): Promise<Response> {
  try {
    // handleCoarena performs no background writes, so it needs no waitUntil hook.
    return await handleCoarena(context.request, context.env ?? {});
  } catch {
    return new Response(
      JSON.stringify({ error: { message: "The Coarena pool failed unexpectedly.", status: 500 } }),
      { status: 500, headers: { "Content-Type": "application/json; charset=utf-8" } },
    );
  }
}
