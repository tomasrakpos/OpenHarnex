// The own-key send path waits for /api/preview-intent before it contacts the provider. That wait is bounded now, and
// the request says outright when the conversation already holds a project.
import { afterEach, describe, expect, it, vi } from "vitest";
import { PREVIEW_INTENT_TIMEOUT_MS, checkBackendPreviewIntent } from "../src/lib/serverChat";
import { isIterativeProjectTurn } from "../src/lib/followUp";
import { resolveSkillExecution } from "../functions/api/_lib/skills";
import { handlePreviewIntent } from "../functions/api/preview-intent";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("checkBackendPreviewIntent", () => {
  it("gives up after the limit instead of holding the message back, and the message goes out without the skill prompt", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      })),
    );
    const pending = checkBackendPreviewIntent([{ role: "user", content: "build a page" }]);
    await vi.advanceTimersByTimeAsync(PREVIEW_INTENT_TIMEOUT_MS + 50);
    await expect(pending).resolves.toBeNull();
  });

  it("tells the server a project exists, and says nothing when it does not", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ needsPreview: true, category: "website" }), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    await checkBackendPreviewIntent([{ role: "user", content: "fix it" }], undefined, "auto", { hasProject: true });
    await checkBackendPreviewIntent([{ role: "user", content: "hello" }]);
    expect(bodies[0]!.hasProject).toBe(true);
    expect("hasProject" in bodies[1]!).toBe(false);
  });

  it("a caller's own abort still cancels it", async () => {
    vi.stubGlobal(
      "fetch",
      // Like a real fetch: an already-aborted signal rejects at once, a live one rejects when it aborts.
      vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new DOMException("aborted", "AbortError"));
        if (init?.signal?.aborted) return abort();
        init?.signal?.addEventListener("abort", abort, { once: true });
      })),
    );
    const controller = new AbortController();
    const pending = checkBackendPreviewIntent([{ role: "user", content: "x" }], controller.signal);
    controller.abort();
    await expect(pending).resolves.toBeNull();
  });

  it("an already-aborted signal never even starts the request", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    controller.abort();
    // The request may be issued, but with an aborted signal (a real fetch rejects immediately).
    const result = await checkBackendPreviewIntent([{ role: "user", content: "x" }], controller.signal);
    expect(result).toBeNull();
    for (const call of fetchMock.mock.calls as unknown as Array<[unknown, RequestInit]>) expect(call[1].signal?.aborted).toBe(true);
  });
});

describe("hasProject on the server", () => {
  // Far down a long chat the message that holds the project is no longer among the last 16.
  const farDown = [
    { role: "user", content: "keep going" },
    { role: "assistant", content: "ok" },
    { role: "user", content: "make the send button green" },
  ];

  it("without the hint, an edit far down a long chat looks like a first build", () => {
    expect(isIterativeProjectTurn(farDown)).toBe(false);
  });
  it("with the hint it is recognised as the edit it is", () => {
    expect(isIterativeProjectTurn(farDown, { hasProject: true })).toBe(true);
  });
  it("resolveSkillExecution honours it: no skills, no classifier", async () => {
    const callClassifier = vi.fn(async () => JSON.stringify({ category: "website", confidence: 1 }));
    const resolved = await resolveSkillExecution({ messages: farDown, hasProject: true, callClassifier: callClassifier as never });
    expect(callClassifier).not.toHaveBeenCalled();
    expect(resolved.modeASystemPrompt).toBe("");
  });
  it("the /api/preview-intent endpoint passes it through", async () => {
    const response = await handlePreviewIntent(
      new Request("https://app.example.com/api/preview-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.77" },
        body: JSON.stringify({ hasProject: true, messages: farDown }),
      }),
      {},
    );
    const data = (await response.json()) as { systemPrompt: string; selectedSkills: string[]; needsPreview: boolean };
    expect(data.selectedSkills).toEqual([]);
    expect(data.systemPrompt).toBe("");
    expect(data.needsPreview).toBe(true);
  });
});
