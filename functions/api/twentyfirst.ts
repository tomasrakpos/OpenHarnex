// Cloudflare Pages Function for /api/twentyfirst.
import { handleTwentyFirst, type TwentyFirstEnv } from "./_lib/twentyfirstHandler";

export const onRequest = ({
  request,
  env,
}: {
  request: Request;
  env?: TwentyFirstEnv;
}) => handleTwentyFirst(request, env ?? {});
