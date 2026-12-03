// API route [[path]]; change request/response handling here; shared auth/validation is in _lib.
import { handleAdmin, type AdminEnv } from "../_lib/adminHandlers";
import { cloudflareContext } from "../_lib/background";

/** Cloudflare Pages Function: /api/admin/* (admin only). */
export async function onRequest(context: { request: Request; env: AdminEnv; waitUntil?: (task: Promise<unknown>) => void }): Promise<Response> {
  return handleAdmin(context.request, context.env ?? {}, cloudflareContext(context));
}
