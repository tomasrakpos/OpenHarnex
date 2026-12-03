// API route health; liveness/readiness probe. Shared logic lives in _lib/healthHandler.
import { handleHealth, type HealthEnv } from "./_lib/healthHandler";
import { cloudflareContext } from "./_lib/background";

/** Cloudflare Pages Function: GET /api/health. */
export async function onRequest(context: { request: Request; env: HealthEnv; waitUntil?: (task: Promise<unknown>) => void }): Promise<Response> {
  return handleHealth(context.request, context.env ?? {}, cloudflareContext(context));
}
