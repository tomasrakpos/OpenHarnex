// @vitest-environment jsdom
// What the preview panel shows when a reply was cut off inside a file. A blank white page used to be the answer:
// an unclosed <script> swallows the rest of the document.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), message: vi.fn(), loading: vi.fn(), dismiss: vi.fn(), custom: vi.fn(), promise: vi.fn() }, Toaster: () => null }));

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}
const origError = console.error;
beforeAll(() => {
  (globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
  window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as unknown as MediaQueryList);
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function () {};
  if (!window.requestAnimationFrame) window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
  console.error = (...args: unknown[]) => {
    if (/IndexedDB|MissingAPIError|indexedDB|Not implemented/i.test(args.map(String).join(" "))) return;
  };
});
afterAll(() => {
  console.error = origError;
});

const GOOD_PAGE = '<!doctype html><html><body><h1>GOOD-LOGIN-PAGE</h1><form id="login"></form></body></html>';
const CUT_PAGE = '<!doctype html><html><body><h1>CUT-OFF-CHAT-PAGE</h1><script>\nfunction send(msg) {\n  if (!msg) {';
const reply = (body: string, closed: boolean) => `Here you go:\n\n\`\`\`html index.html\n${body}${closed ? "\n```" : ""}`;

let cleanup: (() => void) | null = null;
afterEach(() => cleanup?.());

async function mountPanel(contents: Array<{ content: string; finishReason?: string }>) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  const { RightPanelBody } = await import("@/features/layout/RightPanel");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { useChatsStore } = await import("@/stores/chats");
  const { useUiStore } = await import("@/stores/ui");

  const chatId = "chat-1";
  const now = Date.now();
  const messages: Array<Record<string, unknown>> = [];
  let parent: string | null = null;
  contents.forEach((entry, index) => {
    const userId = `u${index}`;
    const assistantId = `a${index}`;
    messages.push({ id: userId, chatId, role: "user", content: `request ${index}`, parentId: parent, attachments: [], createdAt: now + index * 2 });
    messages.push({ id: assistantId, chatId, role: "assistant", content: entry.content, parentId: userId, attachments: [], createdAt: now + index * 2 + 1, status: "completed", ...(entry.finishReason ? { stats: { finishReason: entry.finishReason } } : {}) });
    parent = assistantId;
  });
  const continueMessage = vi.fn(async (_id: string) => undefined);
  useChatsStore.setState({
    chats: [{ id: chatId, title: "Preview", systemPrompt: "", pinned: false, params: { temperature: 0.7, topP: 1, maxTokens: 2048 }, currentLeafId: parent, createdAt: now, updatedAt: now } as never],
    activeChatId: chatId,
    messages: messages as never,
    streaming: null,
    continueMessage,
  });
  useUiStore.getState().setRightTab("preview");

  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(TooltipProvider, null, React.createElement(RightPanelBody, { mode: "desktop" })));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 400));
  });
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  return { host, continueMessage, act };
}

describe("preview panel and a reply that was cut off", () => {
  it("a first page that was cut off is not rendered (it would be blank); the panel says so and offers to continue", async () => {
    const { host, continueMessage, act } = await mountPanel([{ content: reply(CUT_PAGE, false), finishReason: "length" }]);
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.textContent).toContain("This page was cut off");
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Continue"));
    expect(button).toBeTruthy();
    await act(async () => {
      button!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(continueMessage).toHaveBeenCalledWith("a0");
  });

  it("an edit that was cut off keeps showing the last complete page instead of breaking it", async () => {
    const { host } = await mountPanel([{ content: reply(GOOD_PAGE, true), finishReason: "stop" }, { content: reply(CUT_PAGE, false), finishReason: "length" }]);
    const frame = host.querySelector("iframe");
    expect(frame).toBeTruthy();
    const html = frame!.getAttribute("srcdoc") ?? "";
    expect(html).toContain("GOOD-LOGIN-PAGE");
    expect(html).not.toContain("CUT-OFF-CHAT-PAGE");
    expect(host.textContent).not.toContain("This page was cut off");
  });

  it("a normal page is shown as before", async () => {
    const { host } = await mountPanel([{ content: reply(GOOD_PAGE, true), finishReason: "stop" }]);
    const frame = host.querySelector("iframe");
    expect(frame).toBeTruthy();
    expect(frame!.getAttribute("srcdoc") ?? "").toContain("GOOD-LOGIN-PAGE");
    expect(host.textContent).not.toContain("This page was cut off");
  });
});
