/**
 * Remove API-key-shaped tokens from any text that reaches the UI, a log, or an
 * export. The server also scrubs its own pool, but BYOK errors can echo a key
 * from an upstream gateway, so the client applies a final textual guard.
 */
const KEY_PATTERNS: RegExp[] = [
  /\bcoa_[A-Za-z0-9]{8,}\b/g,
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bgsk_[A-Za-z0-9]{8,}\b/g,
  /\bhf_[A-Za-z0-9]{8,}\b/g,
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const pattern of KEY_PATTERNS) out = out.replace(pattern, "[redacted]");
  return out;
}

/**
 * Raw technical/gateway failures must never reach the end user verbatim
 * ("Connection refused", "502 Bad Gateway", "Provider unreachable", ...).
 * Anything that is not an i18n key and not a short human-authored sentence is
 * masked behind a calm, actionable message — the Retry affordance stays.
 */
const TECHNICAL_PATTERNS: RegExp[] = [
  /(connection\s*(refused|reset|closed)|econnrefused|econnreset|etimedout|enotfound|eai_again|socket hang up|half-open)/i,
  /\b(429|50[0234]|52[0-9])\b/,
  /bad gateway|gateway timeout|service unavailable|upstream|overloaded|too many requests|rate.?limit|quota exceeded|resource_exhausted/i,
  /failed to fetch|fetch failed|networkerror|load failed|network request failed/i,
  /(model|provider|router).{0,40}(disconnected|unreachable|unavailable|down|error|timeout|failed|exhausted)/i,
  /invalid (json|response|stream)|unexpected (token|end of)/i,
];

const TECHNICAL_KINDS = new Set(["network", "cors", "timeout", "server", "rate-limit", "http", "unknown"]);

export function isTechnicalErrorMessage(kind: string | undefined, message: string | undefined): boolean {
  if (!message) return false;
  if (/^(error|attach|providers|settings|chat)\./.test(message)) return false;
  if (TECHNICAL_PATTERNS.some((pattern) => pattern.test(message))) return true;
  // Kind says the transport/provider failed but the message carries no i18n key.
  return kind !== undefined && TECHNICAL_KINDS.has(kind) && !/^[A-Za-z0-9_.-]{1,40}$/.test(message.trim());
}

export function localizeError(
  message: string | undefined,
  t: (key: string) => string,
  kind?: string,
): string {
  if (!message) return t("error.generic");
  if (/^(error|attach|providers|settings|chat|router)\./.test(message)) return t(message);
  if (isTechnicalErrorMessage(kind, message)) return t("error.serverBusy");
  return redactSecrets(message);
}
