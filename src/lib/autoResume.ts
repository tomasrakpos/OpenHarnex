/**
 * Picks an interrupted reply up again by itself.
 *
 * When the user switches to another app the phone may freeze the page or drop its connection, and the reply that
 * was streaming stops. Nothing the page does can stop that on every phone (iOS suspends background pages whatever
 * they hold). What can be done is to carry on as soon as the user is back: this coordinator waits until the page is
 * visible and the network is up, then asks the store to continue the reply from where it stopped.
 *
 * Bounded on purpose: a few tries with growing pauses, and never while another reply is being written, so a real
 * outage ends with the usual "Continue" button instead of a loop that spends the user's credits.
 */

/** How many times one reply is picked up automatically. After that the Continue button is the user's. */
export const MAX_AUTO_RESUMES = 3;

const BACKOFF_MS = [1_200, 4_000, 9_000];

export function resumeDelayMs(attempt: number): number {
  return BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!;
}

/**
 * Only failures that are about the connection are worth retrying by themselves. A refused request (bad key, no
 * credits, blocked account, a provider that rejects the request) would fail the same way again.
 */
export function isResumableFailure(kind: string | undefined, hadText: boolean): boolean {
  // The connection itself failed: asking again is the right thing, with or without text already received.
  if (kind === "network") return true;
  // A stream that went quiet AFTER it had started. With nothing received yet, a model that is still thinking would
  // only be made to think (and be billed) again for the same wait, so that case is left to the user.
  if (kind === "timeout") return hadText;
  // The provider (or the relay) dropped the stream part-way through an answer.
  return kind === "server" && hadText;
}

export interface ResumeEnvironment {
  isVisible(): boolean;
  isOnline(): boolean;
  /** No reply is being written right now. */
  isIdle(): boolean;
  /** The reply is still there and still belongs to the chat on screen. */
  stillRelevant(chatId: string, messageId: string): boolean;
  resume(messageId: string): Promise<void>;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export class ResumeCoordinator {
  private pending: { chatId: string; messageId: string } | null = null;
  private readonly attempts = new Map<string, number>();
  private timer: unknown = null;

  constructor(private readonly env: ResumeEnvironment) {}

  /** A reply has just been interrupted by a connection problem. */
  note(chatId: string, messageId: string): void {
    this.pending = { chatId, messageId };
    this.schedule(resumeDelayMs(this.attempts.get(messageId) ?? 0));
  }

  /** The page became visible again, or the network came back: try now (shortly, to let the page settle). */
  nudge(): void {
    if (!this.pending) return;
    this.schedule(800);
  }

  /** The user dealt with it themselves (retry, continue, a new message): stop waiting. */
  forget(messageId?: string): void {
    if (!messageId || this.pending?.messageId === messageId) this.pending = null;
  }

  hasPending(): boolean {
    return this.pending !== null;
  }

  private schedule(delay: number): void {
    if (this.timer !== null) this.env.clearTimer(this.timer);
    this.timer = this.env.setTimer(() => {
      this.timer = null;
      void this.run();
    }, delay);
  }

  private async run(): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    // Wait for the user and the network: nudge() runs this again when either comes back.
    if (!this.env.isVisible() || !this.env.isOnline()) return;
    if (!this.env.isIdle()) {
      // Something else is being written: the user moved on. Do not interfere.
      this.pending = null;
      return;
    }
    if (!this.env.stillRelevant(pending.chatId, pending.messageId)) {
      this.pending = null;
      return;
    }
    const used = this.attempts.get(pending.messageId) ?? 0;
    if (used >= MAX_AUTO_RESUMES) {
      this.pending = null;
      return;
    }
    this.pending = null;
    this.attempts.set(pending.messageId, used + 1);
    try {
      await this.env.resume(pending.messageId);
    } catch {
      // The store reports its own errors; a failed attempt has already noted itself again if it was a connection problem.
    }
  }
}
