// @vitest-environment jsdom
// Behaviour: the real MessageItem walks the two-stage status lifecycle —
// instant "Thinking…" → dynamic action (model <status> tag or prompt
// fallback) → fades out on finish — without layout shift and without ever
// rendering the raw <status> tag.
import { beforeAll, describe, expect, it } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  g.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  };
  window.matchMedia =
    window.matchMedia ||
    ((q: string) =>
      ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as unknown as MediaQueryList);
});

async function flush(ms = 40) {
  const { act } = await import("react");
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

describe("MessageItem live status (two-stage)", () => {
  it("Thinking → <status> action → fades out on finish, with a stable slot and no raw tag", async () => {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { act } = React;
    const { TooltipProvider } = await import("@/components/ui/tooltip");
    const { MessageItem } = await import("@/features/chat/MessageItem");
    const { useChatsStore } = await import("@/stores/chats");
    const { useSettingsStore } = await import("@/stores/settings");
    const { createStreamSafetySanitizer } = await import("@/lib/streamSanitizer");
    type Msg = import("@/lib/types").Message;
    type Streaming = import("@/stores/chats").StreamingState;

    useSettingsStore.setState((s) => ({ settings: { ...s.settings, lang: "fa", showReasoning: false } }));
    const now = Date.now();
    const user: Msg = { id: "u1", chatId: "c1", role: "user", content: "برام لندینگ پیج بساز", parentId: null, attachments: [], createdAt: now - 1000 };
    const assistant: Msg = { id: "a1", chatId: "c1", role: "assistant", content: "", parentId: "u1", attachments: [], createdAt: now, status: "streaming" };
    useChatsStore.setState({ messages: [user, assistant] });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const render = async (message: Msg, streaming: Streaming | null) => {
      await act(async () => {
        root.render(React.createElement(TooltipProvider, null, React.createElement(MessageItem, { message, streaming, isLast: true })));
      });
      await flush();
    };
    const slot = () => host.querySelector<HTMLElement>('[data-slot="message-status"]');
    const statusText = () => {
      const nodes = host.querySelectorAll("[data-status-text]");
      return nodes[nodes.length - 1]?.textContent ?? "";
    };
    const base: Streaming = { chatId: "c1", messageId: "a1", content: "", reasoning: "", startedAt: now };

    // Stage 1: sent, nothing streamed yet → instant Thinking.
    await render(assistant, base);
    const slotNode = slot();
    expect(slotNode?.dataset.statusPhase).toBe("thinking");
    expect(statusText()).toBe("در حال فکر کردن…");
    expect(host.querySelector('[role="status"] .status-pulse-dot.is-thinking')).toBeTruthy();
    // Keep the flex wrapper LTR/left-aligned so Persian status text stays on
    // the left next to the pulse dot instead of jumping to the right edge.
    const statusFlex = host.querySelector<HTMLElement>("[data-status-text]");
    expect(statusFlex?.getAttribute("dir")).toBe("ltr");
    expect(statusFlex?.firstElementChild?.getAttribute("dir")).toBe("auto");
    // Placement: its own row directly UNDER the model-name header row — not
    // inline next to the model name / id badge.
    const header = slotNode!.previousElementSibling as HTMLElement | null;
    expect(header?.textContent).toMatch(/OpenHarnex|\S/);
    expect(header?.contains(slotNode!)).toBe(false);
    expect(header?.querySelector('[data-slot="message-status"]')).toBeNull();
    const row = host.querySelector<HTMLElement>('[role="status"]')!;

    // Stage 2: first chunks carry a <status> tag (half-typed first).
    const sanitizer = createStreamSafetySanitizer();
    let visible = sanitizer.push("<status>در حال ساخت فرو");
    await render(assistant, { ...base, content: visible, liveStatus: sanitizer.getLiveStatus() });
    expect(slot()?.dataset.statusPhase).toBe("thinking"); // tag still being typed → nothing shown yet
    visible = sanitizer.push("شگاه…</status>\n\nحتماً! دارم فروشگاه رو می‌سازم.");
    await render(assistant, { ...base, content: visible, liveStatus: sanitizer.getLiveStatus() });
    expect(slot()).toBe(slotNode); // same node: no remount, no layout jump
    expect(host.querySelector('[role="status"]')).toBe(row); // fixed-height row kept, only the label morphs
    expect(slot()?.dataset.statusPhase).toBe("action");
    expect(statusText()).toBe("در حال ساخت فروشگاه…");
    expect(host.textContent).toContain("حتماً! دارم فروشگاه رو می‌سازم.");
    expect(host.innerHTML).not.toMatch(/&lt;\/?status|<\/?status>/);

    // Finish: status fades away, the time comes back, content stays.
    const finished: Msg = { ...assistant, content: sanitizer.finalize(), status: "completed" };
    useChatsStore.setState({ messages: [user, finished] });
    await render(finished, null);
    expect(slot()).toBe(slotNode);
    expect(slot()?.dataset.statusPhase).toBe("idle");
    await flush(700);
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(host.textContent).toContain("حتماً! دارم فروشگاه رو می‌سازم.");

    await act(async () => root.unmount());
    host.remove();
  });

  it("without a tag, the action comes from the user's verbs once the first chunk arrives", async () => {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { act } = React;
    const { TooltipProvider } = await import("@/components/ui/tooltip");
    const { MessageItem } = await import("@/features/chat/MessageItem");
    const { useChatsStore } = await import("@/stores/chats");
    type Msg = import("@/lib/types").Message;

    const now = Date.now();
    const user: Msg = { id: "u2", chatId: "c2", role: "user", content: "برام لندینگ پیج بساز", parentId: null, attachments: [], createdAt: now - 1000 };
    const assistant: Msg = { id: "a2", chatId: "c2", role: "assistant", content: "", parentId: "u2", attachments: [], createdAt: now, status: "streaming" };
    useChatsStore.setState({ messages: [user, assistant] });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const streaming = { chatId: "c2", messageId: "a2", content: "", reasoning: "", startedAt: now };
    await act(async () => {
      root.render(React.createElement(TooltipProvider, null, React.createElement(MessageItem, { message: assistant, streaming, isLast: true })));
    });
    await flush();
    const text = () => {
      const nodes = host.querySelectorAll("[data-status-text]");
      return nodes[nodes.length - 1]?.textContent ?? "";
    };
    expect(text()).toBe("در حال فکر کردن…");
    await act(async () => {
      root.render(
        React.createElement(TooltipProvider, null, React.createElement(MessageItem, { message: assistant, streaming: { ...streaming, content: "حتماً" }, isLast: true })),
      );
    });
    await flush();
    expect(text()).toBe("در حال ساخت لندینگ پیج…");
    await act(async () => root.unmount());
    host.remove();
  });

  it("a finished project reply shows prose + task card, never raw code in the bubble", async () => {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { act } = React;
    const { TooltipProvider } = await import("@/components/ui/tooltip");
    const { MessageItem } = await import("@/features/chat/MessageItem");
    const { useChatsStore } = await import("@/stores/chats");
    type Msg = import("@/lib/types").Message;
    const now = Date.now();
    const content = [
      "<status>در حال ساخت لندینگ…</status>",
      "لندینگ آماده است.",
      "```html index.html",
      '<!doctype html><html><head><title>Coffee Shop</title></head><body><button class="cta">Order now</button><style>.cta{background:#c2410c}</style></body></html>',
      "```",
      "دکمه سفارش اضافه شد.",
      '<openbeni-suggestions>["طراحی بخش نظرات مشتریان","افزودن دارک‌مود"]</openbeni-suggestions>',
    ].join("\n");
    const user: Msg = { id: "u3", chatId: "c3", role: "user", content: "برام لندینگ کافه بساز", parentId: null, attachments: [], createdAt: now - 1000 };
    const assistant: Msg = { id: "a3", chatId: "c3", role: "assistant", content, parentId: "u3", attachments: [], createdAt: now, status: "completed" };
    useChatsStore.setState({ messages: [user, assistant] });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(React.createElement(TooltipProvider, null, React.createElement(MessageItem, { message: assistant, streaming: null, isLast: true })));
    });
    await flush();
    const text = host.textContent ?? "";
    expect(text).toContain("لندینگ آماده است.");
    expect(text).toContain("دکمه سفارش اضافه شد.");
    expect(text).toContain("Coffee Shop"); // the task card (title from the page)
    expect(text).toContain("Preview");
    expect(text).toContain("طراحی بخش نظرات مشتریان"); // model chips, not fallbacks
    for (const leak of ["<!doctype", "Order now", ".cta{", "```", "<status", "در حال ساخت لندینگ", "openbeni-suggestions"]) {
      expect(text, leak).not.toContain(leak);
    }
    expect(host.querySelector("pre")).toBeNull();
    await act(async () => root.unmount());
    host.remove();
  });
});
