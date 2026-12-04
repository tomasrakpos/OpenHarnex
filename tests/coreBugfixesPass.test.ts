import { describe, expect, it } from "vitest";
import { CONTINUITY_RULES_BLOCK, HARNEX_IDENTITY_BLOCK } from "../functions/api/_lib/skills/injection";
import {
  extractDynamicStreamStatus,
  generateActionStatus,
} from "../src/lib/actionStatus";
import {
  isTerminalAuthRevocationError,
  isTransientNetworkAuthError,
} from "../src/lib/authService";
import { ITERATIVE_SYSTEM_DIRECTIVE } from "../src/lib/iterativePayload";
import { performSecureLogout } from "../src/lib/ownerData";
import { buildPreviewHtml } from "../src/lib/previewHtml";
import { onUserSubmitStatus } from "../src/lib/statusManager";
import { isLobbyPath, parseChatIdFromPath } from "../src/lib/urlRouter";
import { buildApiInputs } from "../src/stores/chats";
import type { AIModel, Attachment, Message, Provider } from "../src/lib/types";

describe("Core Bugfixes Engineering Pass (Mobile Scroll + 7 Bugs + Identity Policy)", () => {
  it("Bug 1: distinguishes transient network/timeout/5xx errors from real 401 token revocation", () => {
    expect(isTransientNetworkAuthError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isTransientNetworkAuthError({ status: 503, message: "Bad Gateway" })).toBe(true);
    expect(isTransientNetworkAuthError({ status: 408, message: "Request Timeout" })).toBe(true);
    expect(isTerminalAuthRevocationError(new TypeError("Failed to fetch"))).toBe(false);
    expect(isTerminalAuthRevocationError({ status: 502, message: "Upstream error" })).toBe(false);
    expect(
      isTerminalAuthRevocationError({ status: 401, code: "refresh_token_not_found" }),
    ).toBe(true);
  });

  it("Bug 2: exposes performSecureLogout from ownerData for atomic session + IndexedDB + store wipe", () => {
    expect(typeof performSecureLogout).toBe("function");
  });

  it("Bug 3: never resolves a chat id on `/` and supports both `/c/:id` and `/chat/:id`", () => {
    expect(isLobbyPath("/")).toBe(true);
    expect(parseChatIdFromPath("/")).toBeNull();
    expect(parseChatIdFromPath("/c/abc-123")).toBe("abc-123");
    expect(parseChatIdFromPath("/chat/abc-123")).toBe("abc-123");
  });

  it("Bug 4: compiles raw .jsx/.tsx with @babel/standalone and wraps syntax errors into #error-boundary", () => {
    const jsxOut = buildPreviewHtml([
      {
        path: "App.jsx",
        language: "jsx",
        content: "export default function App() { return <div className='p-4'>Hello JSX</div>; }",
      },
    ]);
    expect(jsxOut.runnable).toBe(true);
    expect(jsxOut.html).toContain("@babel/standalone/babel.min.js");
    expect(jsxOut.html).toContain('id="error-boundary"');
    expect(jsxOut.html).toContain("[JSX/TSX SyntaxError in ");

    // Also converts <script src="App.jsx"> inside index.html to text/babel with @babel/standalone
    const htmlWithJsx = buildPreviewHtml([
      {
        path: "index.html",
        language: "html",
        content: "<!doctype html><html><head></head><body><div id='demo'></div><script src='widget.jsx'></script></body></html>",
      },
      {
        path: "widget.jsx",
        language: "jsx",
        content: "console.log('jsx');",
      },
    ]);
    expect(htmlWithJsx.html).toContain('type="text/babel"');
    expect(htmlWithJsx.html).toContain("@babel/standalone/babel.min.js");
  });

  it("Bug 5: attaches Project File Tree + Current Codebase State + incremental preservation directive even without editContext", async () => {
    const baseMsg = (overrides: Partial<Message>): Message => ({
      id: Math.random().toString(36).slice(2),
      chatId: "chat-1",
      role: "user",
      content: "",
      parentId: null,
      attachments: [],
      createdAt: Date.now(),
      ...overrides,
    });
    const thread: Message[] = [
      baseMsg({ role: "user", content: "یک فرم ورود بساز" }),
      baseMsg({
        role: "assistant",
        content: "```tsx App.tsx\nexport default function App(){ return <form>Login</form>; }\n```",
      }),
      baseMsg({ role: "user", content: "دکمه ورود را آبی کن" }),
    ];
    const inputs = await buildApiInputs(
      thread,
      new Map<string, Attachment>(),
      {} as Provider,
      {} as AIModel,
    );
    const last = inputs[inputs.length - 1]!;
    expect(last.content).toContain("=== CURRENT ACTIVE CODE STATE ===");
    expect(last.content).toContain("Project File Tree:");
    expect(last.content).toContain("- App.tsx");
    expect(last.content).toContain("این پروژه در حال توسعه تدریجی است؛ کدهای موجود را حفظ کرده و تنها تغییرات درخواستی را روی فایل‌ها اعمال کن");
  });

  it("Bug 6: resets previous status on submit, strips injected code snapshots, and extracts live <thought> / file-fence status", () => {
    const historyLog: string[] = [];
    const target = {
      setStatusMessage: (s: string) => historyLog.push(s),
    };
    onUserSubmitStatus(target, "یک فرم ورود بساز", "fa", "website");
    onUserSubmitStatus(target, "قیمت بیت‌کوین چنده؟", "fa", "chat");
    expect(historyLog[0]).toBe("");
    expect(historyLog[1]).toContain("ورود");
    expect(historyLog[2]).toBe("");
    expect(historyLog[3]).toBe("در حال استعلام نرخ و اطلاعات مالی…");

    // Injected snapshot with old "login" code must NOT poison the new prompt's status
    const promptWithOldSnapshot =
      "=== CURRENT ACTIVE CODE STATE ===\n```html index.html\n<form>صفحه ورود و لاگین</form>\n```\n---\nیک چت‌روم بساز";
    expect(generateActionStatus(promptWithOldSnapshot, "fa", "website")).toBe(
      "در حال طراحی و کدنویسی سیستم چت‌روم…",
    );

    // Live <thought> extraction
    expect(
      extractDynamicStreamStatus({
        userPrompt: "وضعیت بازار چطوره؟",
        streamText: "<thought>کاربر قیمت بیت‌کوین را می‌خواهد بررسی کند</thought>",
        lang: "fa",
      }),
    ).toBe("در حال استعلام قیمت بیت‌کوین…");

    // Live code fence filename extraction
    expect(
      extractDynamicStreamStatus({
        userPrompt: "بخش گفتگو را بساز",
        streamText: "```tsx src/components/ChatRoom.tsx\nexport function ChatRoom() {",
        lang: "fa",
        mode: "website",
      }),
    ).toBe("در حال کدنویسی src/components/ChatRoom.tsx…");
  });

  it("Rule 4.4: Harnex identity lives ONLY in the gated identity block, never in continuity or the client directive", () => {
    // The identity + anti-leak policy is enforced, but isolated so it can be
    // injected server-side ONLY for a router with agent_mode = true.
    expect(HARNEX_IDENTITY_BLOCK).toContain("Harnex Agent");
    expect(HARNEX_IDENTITY_BLOCK).toContain(
      "من هارنکس ایجنت (Harnex Agent) هستم، هوش مصنوعی اختصاصی پلتفرم OpenHarnex که برای توسعه وب و کدنویسی طراحی شده‌ام.",
    );
    expect(HARNEX_IDENTITY_BLOCK).toContain("سلام، من Harnex هستم");
    // BYOK / direct / chat paths must NEVER carry the identity claim.
    expect(CONTINUITY_RULES_BLOCK).not.toContain("Harnex Agent");
    expect(ITERATIVE_SYSTEM_DIRECTIVE).not.toContain("Harnex Agent");
    expect(ITERATIVE_SYSTEM_DIRECTIVE).not.toContain("هارنکس ایجنت");
  });
});

describe("resolveStatusMode (status follows the real classification, not a pinned picker)", () => {
  it("prefers the backend-classified skill, then the prompt, then project state", async () => {
    const { resolveStatusMode, getDynamicStatus } = await import("../src/lib/statusManager");
    expect(resolveStatusMode({ skillId: "game", prompt: "hello" })).toBe("game");
    expect(resolveStatusMode({ skillId: "chat", prompt: "build me a website", previewEnabled: true })).toBe("chat");
    expect(resolveStatusMode({ skillMode: "auto", prompt: "یک وب‌سایت فروشگاهی بساز" })).toBe("website");
    expect(resolveStatusMode({ skillMode: "auto", prompt: "برام یک بازی بساز" })).toBe("game");
    expect(resolveStatusMode({ skillMode: "auto", prompt: "what's the capital of France?" })).toBe("chat");
    expect(resolveStatusMode({ skillMode: "auto", prompt: "make the colors warmer", previewEnabled: true })).toBe("website");
    // a project follow-up gets a build status, an ordinary question never does
    expect(getDynamicStatus("make it better", "en", resolveStatusMode({ prompt: "make it better", previewEnabled: true }))).toMatch(/project/i);
    expect(getDynamicStatus("make it better", "en", resolveStatusMode({ prompt: "make it better" }))).toMatch(/answer/i);
  });
});
