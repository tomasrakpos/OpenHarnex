// API route [[path]]; change request/response handling here; shared auth/validation is in _lib.
import { handleAuth, type AuthRouteEnv } from "../_lib/authHandlers";
import { cloudflareContext } from "../_lib/background";

export async function onRequest(context: { request: Request; env: AuthRouteEnv; waitUntil?: (task: Promise<unknown>) => void }): Promise<Response> {
  return handleAuth(context.request, context.env ?? {}, cloudflareContext(context));
}
