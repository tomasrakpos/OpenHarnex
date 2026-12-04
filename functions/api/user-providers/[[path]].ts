// API route user-providers; user-added (BYOK) providers and models (/api/user-providers/*).
import { handleUserProviders, type UserProviderEnv } from "../_lib/userProviders";
import { cloudflareContext } from "../_lib/background";

export async function onRequest(context: { request: Request; env: UserProviderEnv; waitUntil?: (task: Promise<unknown>) => void }): Promise<Response> {
  return handleUserProviders(context.request, context.env ?? {}, cloudflareContext(context));
}
