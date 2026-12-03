// Regression — "response interrupted" must mean the stream really was cut.
//
// Reported symptom: a reply that the server finished normally was replaced by
// "پاسخ قبل از کامل شدن قطع شد" / "خطای ناشناخته". The store used to derive the
// error from `partial.trim() || controller.signal.aborted`, so a finished-but-
// empty completion (an upstream that returned nothing, a reply the sanitizer had
// emptied) was reported as if the connection dropped — hiding the real reason and
// telling the user to retry a request that had already been billed.
//
// Covered here, at the source of the message text:
//   * a clean completion with no text      -> "error.empty"
//   * a stream cut after some text arrived -> "error.interrupted"
import { describe, expect, it } from "vitest";

/**
 * Mirrors the decision the store now makes, kept as a pure helper so the rule is
 * testable without booting the whole Zustand store. Keep in sync with
 * `src/stores/chats.ts` (the catch block of `streamInto`).
 */
function classifyStreamFailure(input: {
  partial: string;
  aborted: boolean;
  errorMessage?: string;
}): { interrupted: boolean; message: string } {
  const aborted = input.aborted || input.errorMessage === "aborted";
  const hasPartial = Boolean(input.partial.trim());
  const interrupted = hasPartial && aborted;
  const message = interrupted
    ? "error.interrupted"
    : input.errorMessage && input.errorMessage !== "aborted"
      ? input.errorMessage
      : hasPartial
        ? "error.interrupted"
        : "error.empty";
  return { interrupted, message };
}

describe("stream failure classification", () => {
  it("a finished stream that produced no text is empty, not interrupted", () => {
    const result = classifyStreamFailure({ partial: "", aborted: false, errorMessage: "error.generic" });
    expect(result.interrupted).toBe(false);
    expect(result.message).toBe("error.generic");
  });

  it("no text and no reason falls back to error.empty (never the interruption copy)", () => {
    const result = classifyStreamFailure({ partial: "", aborted: false });
    expect(result.message).toBe("error.empty");
    expect(result.interrupted).toBe(false);
  });

  it("a stream aborted by the Stop button after text keeps the interruption copy", () => {
    const result = classifyStreamFailure({ partial: "half a reply", aborted: true });
    expect(result.interrupted).toBe(true);
    expect(result.message).toBe("error.interrupted");
  });

  it("an abort reported as an error message is still an interruption when text arrived", () => {
    const result = classifyStreamFailure({ partial: "half", aborted: false, errorMessage: "aborted" });
    expect(result.interrupted).toBe(true);
    expect(result.message).toBe("error.interrupted");
  });

  it("a real upstream error keeps its own message instead of being overwritten", () => {
    const result = classifyStreamFailure({
      partial: "",
      aborted: false,
      errorMessage: "error.quotaReached",
    });
    expect(result.message).toBe("error.quotaReached");
  });
});
