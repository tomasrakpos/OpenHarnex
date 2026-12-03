// @vitest-environment jsdom
// Behavioural guard for cross-window message validation in the preview panel.
//
// The panel acts on instructions from the live preview frame: console lines,
// Studio edits, the watchdog handshake, and the one-click "fix this error"
// button that sends a paid AI request. A message from any other window must
// never reach the chat, the console, or the Studio state.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const toastSpy = {
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  message: vi.fn(),
  loading: vi.fn(),
  dismiss: vi.fn(),
  custom: vi.fn(),
  promise: vi.fn(),
};
vi.mock("sonner", () => ({ toast: toastSpy, Toaster: () => null }));

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const errors: unknown[] = [];
const origError = console.error;
beforeAll(() => {
  (globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
  window.matchMedia =
    window.matchMedia ||
    ((q: string) =>
      ({
        matches: false,
        media: q,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        onchange: null,
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList);
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function () {};
  if (!window.requestAnimationFrame) {
    window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
  }
  console.error = (...args: unknown[]) => {
    const text = args.map(String).join(" ");
    if (/IndexedDB|MissingAPIError|indexedDB|Not implemented/i.test(text)) return;
    errors.push(text);
  };
});
afterAll(() => {
  console.error = origError;
});

async function flush(ms = 30) {
  const { act } = await import("react");
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

describe("preview panel message validation", () => {
  it("ignores forged messages and honours only the mounted preview frame", { timeout: 30_000 }, async () => {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { act } = React;
    const { RightPanelBody } = await import("@/features/layout/RightPanel");
    const { TooltipProvider } = await import("@/components/ui/tooltip");
    const { useChatsStore } = await import("@/stores/chats");
    const { useUiStore } = await import("@/stores/ui");

    const chatId = "chat-1";
    const now = Date.now();
    useChatsStore.setState({
      chats: [
        {
          id: chatId,
          title: "Preview",
          systemPrompt: "",
          pinned: false,
          params: { temperature: 0.7, topP: 1, maxTokens: 2048 },
          currentLeafId: "m2",
          createdAt: now,
          updatedAt: now,
        },
      ],
      activeChatId: chatId,
      messages: [
        {
          id: "m1",
          chatId,
          role: "user",
          content: "Build a page",
          parentId: null,
          attachments: [],
          createdAt: now,
        },
        {
          id: "m2",
          chatId,
          role: "assistant",
          content: "Here you go:\n\n```html index.html\n<!doctype html><html><body>hi</body></html>\n```",
          parentId: "m1",
          attachments: [],
          createdAt: now,
        },
      ],
      streaming: null,
    });
    useUiStore.getState().setRightTab("preview");

    const send = vi.fn(async (_payload: unknown) => undefined);
    useChatsStore.setState({ send });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(RightPanelBody, { mode: "desktop" }),
        ),
      );
    });
    await flush(400);

    const frame = host.querySelector("iframe");
    expect(frame).toBeTruthy();
    const previewWindow = frame!.contentWindow;
    expect(previewWindow).toBeTruthy();

    // A window the app did not mount: a site that window.open()ed the app, a
    // popup the sandboxed preview opened, or another tab.
    const attacker = { postMessage: () => undefined } as unknown as Window;
    const fire = (data: unknown, source: MessageEventSource | null) =>
      window.dispatchEvent(new MessageEvent("message", { data, source }));

    // 1. Forged AI-fix requests never reach the chat (no credits spent).
    fire({ type: "TRIGGER_AI_FIX", error: "attacker text" }, attacker);
    fire({ type: "TRIGGER_AI_FIX", error: "attacker text" }, window);
    fire({ type: "TRIGGER_AI_FIX", error: "attacker text" }, null);
    await flush();
    expect(send).not.toHaveBeenCalled();

    // 2. Forged Studio commands never change panel state (no toast).
    fire({ __ohStudio: true, type: "element-deleted" }, attacker);
    fire({ __ohStudio: true, type: "code-applied", ok: true }, attacker);
    fire({ __ohStudio: true, type: "capture-result", requestId: "x", dataUrl: "data:," }, attacker);
    await flush();
    expect(toastSpy.success).not.toHaveBeenCalled();
    expect(toastSpy.error).not.toHaveBeenCalled();

    // 3. Forged console / handshake traffic is dropped too.
    fire({ __apiset: true, type: "error", args: ["forged"] }, attacker);
    fire({ __ohPreview: true, type: "PREVIEW_READY" }, attacker);
    await flush();
    expect(send).not.toHaveBeenCalled();

    // 4. The real preview frame is still trusted.
    fire({ type: "TRIGGER_AI_FIX", error: "TypeError: x is not a function" }, previewWindow);
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(String(send.mock.calls[0]![0])).toContain("TypeError: x is not a function");

    // 5. A second request inside the cooldown is ignored, so model-written
    //    preview code cannot loop auto-fixes and drain the balance.
    fire({ type: "TRIGGER_AI_FIX", error: "again" }, previewWindow);
    await flush();
    expect(send).toHaveBeenCalledTimes(1);

    // 6. Legitimate Studio traffic from the frame still works.
    fire({ __ohStudio: true, type: "element-deleted" }, previewWindow);
    await flush();
    expect(toastSpy.success).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
    host.remove();
    expect(errors).toEqual([]);
  });
});
