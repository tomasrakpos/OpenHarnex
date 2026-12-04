// Cloudflare Pages Function for /api/routers/:id.
import { handleRouters, type RoutersEnv } from "../_lib/routersHandler";
import { cloudflareContext } from "../_lib/background";

export const onRequest = (context: {
  request: Request;
  env?: RoutersEnv;
  waitUntil?: (task: Promise<unknown>) => void;
}) => handleRouters(context.request, context.env ?? {}, cloudflareContext(context));
