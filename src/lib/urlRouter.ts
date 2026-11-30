/**
 * Phase 3: Clean Lobby (`/`) vs Conversation (`/c/:id`) URL Router.
 *
 * Guarantees:
 * - Opening `/` (or a new tab / refreshing `/`) ALWAYS lands in the clean
 *   Lobby (`activeChatId = null`) instead of trapping the user inside their
 *   previous conversation.
 * - Opening or refreshing `/c/:id` loads that exact conversation.
 * - Clicking a conversation in the sidebar or sending the first message in
 *   the Lobby updates the URL smoothly to `/c/:id` via History API.
 */

const CHAT_ROUTE_RE = /^\/(?:c|chat)\/([^/?#]+)\/?$/;

export function parseChatIdFromPath(pathname?: string): string | null {
  const target =
    pathname ?? (typeof window !== "undefined" ? window.location.pathname : "/");
  const match = CHAT_ROUTE_RE.exec(target);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export function isLobbyPath(pathname?: string): boolean {
  const target =
    pathname ?? (typeof window !== "undefined" ? window.location.pathname : "/");
  return target === "/" || target === "";
}

export function isAdminPath(pathname?: string): boolean {
  const target =
    pathname ?? (typeof window !== "undefined" ? window.location.pathname : "/");
  return target === "/admin" || target.startsWith("/admin/");
}

export function navigateToLobby(options?: { replace?: boolean }): void {
  if (typeof window === "undefined" || isAdminPath()) return;
  if (window.location.pathname === "/" && !window.location.search) return;
  try {
    if (options?.replace) {
      window.history.replaceState(null, "", "/");
    } else {
      window.history.pushState(null, "", "/");
    }
    window.dispatchEvent(new CustomEvent("openharnex:route", { detail: { chatId: null } }));
  } catch {
    // Ignore History API errors in restricted test environments.
  }
}

export function navigateToConversation(
  chatId: string,
  options?: { replace?: boolean },
): void {
  if (!chatId || typeof window === "undefined" || isAdminPath()) return;
  const nextPath = `/c/${encodeURIComponent(chatId)}`;
  if (window.location.pathname === nextPath) return;
  try {
    if (options?.replace) {
      window.history.replaceState(null, "", nextPath);
    } else {
      window.history.pushState(null, "", nextPath);
    }
    window.dispatchEvent(new CustomEvent("openharnex:route", { detail: { chatId } }));
  } catch {
    // Ignore History API errors in restricted test environments.
  }
}
