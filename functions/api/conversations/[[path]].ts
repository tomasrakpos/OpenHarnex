// API route conversations; cloud conversations, messages, artifacts & ilike search (/api/conversations/*).
import { handleConversations, type ConversationsEnv } from "../_lib/conversationsHandler";
import { cloudflareContext } from "../_lib/background";

export async function onRequest(context: {
  request: Request;
  env: ConversationsEnv;
  waitUntil?: (task: Promise<unknown>) => void;
}): Promise<Response> {
  return handleConversations(context.request, context.env ?? {}, cloudflareContext(context));
}
