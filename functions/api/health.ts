// API route health; liveness/readiness probe. Shared logic lives in _lib/healthHandler.
import { handleHealth, type HealthEnv } from "./_lib/healthHandler";

/** Cloudflare Pages Function: GET /api/health. */
export async function onRequest(context: { request: Request; env: HealthEnv }): Promise<Response> {
  return handleHealth(context.request, context.env ?? {});
}
