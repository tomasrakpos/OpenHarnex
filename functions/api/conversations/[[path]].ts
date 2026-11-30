// API route conversations; cloud conversations, messages, artifacts & ilike search (/api/conversations/*).
import { handleConversations, type ConversationsEnv } from "../_lib/conversationsHandler";

export async function onRequest(context: {
  request: Request;
  env: ConversationsEnv;
}): Promise<Response> {
  return handleConversations(context.request, context.env ?? {});
}
