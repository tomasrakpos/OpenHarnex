/**
 * Background-task plumbing for the edge runtimes.
 *
 * Cloudflare Pages Functions and Vercel Edge cancel work that is neither
 * awaited nor registered with the platform's `waitUntil` once the handler has
 * returned its response. Every best-effort database write (key health, usage
 * rows, audit rows, activity touches) therefore has to be handed to
 * `waitUntil` instead of being left floating.
 *
 * Handlers take an optional `HandlerContext` as their third argument; the
 * Cloudflare entry files forward `context.waitUntil`, the Vercel adapter
 * resolves it from the request context. When no platform hook exists (tests,
 * `vite dev`, unknown runtimes) the task is kept in a module-level set so it
 * still runs to completion in a long-lived process and can be awaited with
 * `flushBackground()`.
 */

export type WaitUntil = (task: Promise<unknown>) => void;

export interface HandlerContext {
  waitUntil?: WaitUntil;
}

/**
 * Build a `HandlerContext` from a Cloudflare Pages Functions event context.
 * The method is wrapped (not passed by reference) so `this` stays bound.
 */
export function cloudflareContext(context: { waitUntil?: WaitUntil }): HandlerContext {
  return typeof context.waitUntil === "function" ? { waitUntil: (task) => context.waitUntil!(task) } : {};
}

const pending = new Set<Promise<unknown>>();

/**
 * Register a best-effort task with the platform so it survives the response.
 * The task must never reject into the void: failures are logged, never thrown.
 */
export function runInBackground(ctx: HandlerContext | undefined, task: Promise<unknown>): void {
  const settled = Promise.resolve(task).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[background] task failed: ${message}`);
  });

  const waitUntil = ctx?.waitUntil;
  if (typeof waitUntil === "function") {
    try {
      waitUntil(settled);
      return;
    } catch {
      // A platform hook that refuses the task must not break the response.
    }
  }

  pending.add(settled);
  void settled.then(
    () => pending.delete(settled),
    () => pending.delete(settled),
  );
}

/**
 * Await every task that could not be handed to the platform. Used by tests for
 * determinism and by the Vercel adapter as a fallback for non-streaming
 * responses on runtimes that expose no `waitUntil`.
 */
export async function flushBackground(timeoutMs = 5_000): Promise<void> {
  if (pending.size === 0) return;
  const all = Promise.allSettled([...pending]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  try {
    await Promise.race([all, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Number of tasks currently tracked outside a platform hook (tests/diagnostics). */
export function pendingBackgroundCount(): number {
  return pending.size;
}

/**
 * Vercel Edge exposes the per-request context (including `waitUntil`) through a
 * global symbol rather than a function argument. Resolved defensively so the
 * adapter works whether or not the symbol exists.
 */
export function platformWaitUntil(): WaitUntil | undefined {
  try {
    const key = Symbol.for("@vercel/request-context");
    const store = (globalThis as unknown as Record<symbol, unknown>)[key] as
      | { get?: () => { waitUntil?: WaitUntil } | undefined }
      | undefined;
    const ctx = store?.get?.();
    if (ctx && typeof ctx.waitUntil === "function") return ctx.waitUntil.bind(ctx);
  } catch {
    // Not running on Vercel Edge (or an unexpected shape) — no hook available.
  }
  return undefined;
}
