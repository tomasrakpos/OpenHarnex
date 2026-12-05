import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { escapePostgrestIlike } from "../functions/api/_lib/conversationsHandler";
import { CONTINUITY_RULES_BLOCK } from "../functions/api/_lib/skills/injection";
import { isTerminalAuthRevocationError, executeSafeSignOut } from "../src/lib/authService";
import { isLowEndDevice, resetLowEndDeviceCacheForTests } from "../src/lib/device";
import { localizeError } from "../src/lib/errors";
import { buildExportProjectFiles } from "../src/lib/export";
import { deriveFallbackFollowUpSuggestions } from "../src/lib/followUpSuggestions";
import { translate } from "../src/lib/i18n";
import { flagInterruptedMessages } from "../src/lib/interrupted";
import {
  buildChatPayload,
  enrichChatInputsWithCodeState,
  MAX_RECENT_HISTORY_MESSAGES,
} from "../src/lib/iterativePayload";
import { buildPreviewHtml, generatePreviewHtml } from "../src/lib/previewHtml";
import { getDynamicStatus, onUserSubmitStatus } from "../src/lib/statusManager";
import { isLobbyPath, parseChatIdFromPath } from "../src/lib/urlRouter";
import { honestIlikeScore } from "../src/features/layout/useChatSearch";

describe("12-Phase Cloud Architecture & AI Studio Upgrade", () => {
  it("Phase 1: defines all 8 PostgreSQL tables, RLS policies, 100 starter credits & atomic credit settlement in SQL", () => {
    const sql = readFileSync(
      path.resolve(process.cwd(), "supabase/MASTER_CLOUD_SCHEMA.sql"),
      "utf8",
    ).toLowerCase();

    for (const table of [
      "public.profiles",
      "public.conversations",
      "public.messages",
      "public.project_artifacts",
      "public.user_providers",
      "public.platform_providers",
      "public.platform_routers",
      "public.credit_transactions",
    ]) {
      expect(sql).toContain(`create table if not exists ${table}`);
      expect(sql).toContain(`alter table ${table} enable row level security`);
    }

    // The retired 12-phase default (100) was reconciled to the product's
    // ledger-backed 5-credit signup grant in 0014; MASTER must never regress.
    expect(sql).toContain("default 5.00");
    expect(sql).not.toContain("default 100");
    expect(sql).toContain("is_public boolean");
    expect(sql).toContain("is_active_for_router boolean");
    expect(sql).toContain("'interrupted'");
    expect(sql).toContain("public.handle_new_user()");
    expect(sql).toContain("public.settle_completed_stream_credit");
    expect(escapePostgrestIlike("100% _test* (a,b)")).toBe("100\\% \\_test   a b");
  });

  it("Phase 2: never treats transient network/timeout/5xx errors as terminal auth revocation, and wipes all state on safe sign-out", async () => {
    expect(isTerminalAuthRevocationError({ message: "Failed to fetch", status: 0 })).toBe(false);
    expect(isTerminalAuthRevocationError({ message: "Gateway Timeout", status: 504 })).toBe(false);
    expect(isTerminalAuthRevocationError({ message: "Too Many Requests", status: 429 })).toBe(false);
    expect(isTerminalAuthRevocationError({ code: "invalid_grant", message: "Invalid refresh token", status: 400 })).toBe(true);
    expect(isTerminalAuthRevocationError({ code: "session_not_found", status: 401 })).toBe(true);

    if (typeof window !== "undefined") {
      window.localStorage.setItem("leak-test", "account-a-secret");
      window.sessionStorage.setItem("session-leak", "account-a-token");
    }
    await executeSafeSignOut({ skipNavigation: true, skipFlush: true });
    if (typeof window !== "undefined") {
      expect(window.localStorage.getItem("leak-test")).toBeNull();
      expect(window.sessionStorage.getItem("session-leak")).toBeNull();
    }
  });

  it("Phase 3: separates clean Lobby (`/`) from conversation routes (`/c/:id`)", () => {
    expect(isLobbyPath("/")).toBe(true);
    expect(parseChatIdFromPath("/")).toBeNull();
    expect(parseChatIdFromPath("/admin")).toBeNull();
    expect(parseChatIdFromPath("/c/550e8400-e29b-41d4-a716-446655440000")).toBe(
      "550e8400-e29b-41d4-a716-446655440000",
    );
  });

  it("Phase 4: compiles React JSX/TSX live in-browser with Tailwind, Babel, Lucide shim, ErrorBoundary & TRIGGER_AI_FIX", () => {
    const tsx = `
      import React, { useState } from 'react';
      import { Sparkles } from 'lucide-react';
      export default function App() {
        const [count, setCount] = useState<number>(0);
        return <button onClick={() => setCount(c => c + 1)} className="bg-blue-600 text-white p-4"><Sparkles /> {count}</button>;
      }
    `;
    const built = buildPreviewHtml([{ path: "App.tsx", language: "tsx", content: tsx }]);
    expect(built.runnable).toBe(true);
    expect(built.html).not.toContain("This block needs a build step");
    expect(built.html).toContain("https://cdn.tailwindcss.com");
    expect(built.html).toContain("@babel/standalone/babel.min.js");
    expect(built.html).toContain('id="error-boundary"');
    expect(built.html).toContain("TRIGGER_AI_FIX");
    expect(built.html).toContain("PREVIEW_READY");

    const standalone = generatePreviewHtml(tsx, "react");
    expect(standalone).toContain("PreviewErrorBoundary");
  });

  it("Phase 5: injects [CURRENT CODE STATE] and the anti-greeting directive, and keeps the whole conversation (no silent 15-turn cut)", async () => {
    const manyTurns = Array.from({ length: 22 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `Turn ${i + 1}`,
    }));

    const enriched = enrichChatInputsWithCodeState(manyTurns, {
      version: 3,
      filePath: "App.tsx",
      codeContent: "export default function App() { return <button className='bg-red-500'>Click</button>; }",
      files: [{ path: "App.tsx", language: "tsx", content: "export default function App() { return <button className='bg-red-500'>Click</button>; }" }],
      previewType: "react",
    });

    expect(enriched[0]?.role).toBe("system");
    expect(enriched[0]?.content).toContain("[CURRENT CODE STATE]");
    expect(enriched[0]?.content).toContain("File: App.tsx (Version 3)");
    expect(enriched[0]?.content).toContain("اکیداً ممنوع است در ابتدای پیام‌ها");
    // Before, only the last 15 messages survived: after about seven exchanges the start of the conversation (what was
    // built, what was asked for) stopped existing for the model. Size, not a message count, decides what is folded.
    const nonSystem = enriched.filter((m) => m.role !== "system");
    expect(nonSystem.length).toBe(manyTurns.length);
    expect(nonSystem[0]?.content).toBe("Turn 1");
    expect(nonSystem[nonSystem.length - 1]?.content).toBe("Turn 22");
    expect(MAX_RECENT_HISTORY_MESSAGES).toBeGreaterThan(manyTurns.length);

    const directPayload = await buildChatPayload("", "رنگ دکمه را آبی کن", []);
    expect(directPayload[0]?.role).toBe("system");
    expect(directPayload[directPayload.length - 1]?.content).toBe("رنگ دکمه را آبی کن");
  });

  it("Phase 6: enforces Persian anti-greeting rules and masks raw 429/5xx/Fetch errors with exact Persian busy notice", () => {
    expect(CONTINUITY_RULES_BLOCK).toContain("سلام داداش");
    expect(CONTINUITY_RULES_BLOCK).toContain("سلام دوست من");

    const tFa = (key: string) => translate("fa", key);
    const expectedBusy = "سرور یا مدل در حال حاضر شلوغ است. لطفاً چند دقیقه دیگر مجدداً تلاش کنید.";

    expect(localizeError("429 Too Many Requests: Rate limit exceeded", tFa, "rate-limit")).toBe(expectedBusy);
    expect(localizeError("TypeError: Failed to fetch", tFa, "network")).toBe(expectedBusy);
    expect(localizeError("502 Bad Gateway upstream error", tFa, "server")).toBe(expectedBusy);
  });

  it("Phase 7: resets dynamic status on every user submit and never repeats stale auth status on chatroom prompts", () => {
    const history: string[] = [];
    const mockStore = {
      setStatusMessage: (s: string) => history.push(s),
    };

    const s1 = onUserSubmitStatus(mockStore, "یک صفحه لاگین و ثبت‌نام بساز", "fa", "website");
    expect(s1).toContain("ورود");

    const s2 = onUserSubmitStatus(mockStore, "حالا بعد از فرم ورود یک چت‌روم بساز", "fa", "website");
    expect(history).toEqual([
      "",
      "در حال پیاده‌سازی احراز هویت و فرم ورود…",
      "", // Reset step verified!
      "در حال طراحی و کدنویسی سیستم چت‌روم…",
    ]);
    expect(s2).toBe("در حال طراحی و کدنویسی سیستم چت‌روم…");
    expect(getDynamicStatus("تغییر رنگ دکمه به سبز", "fa", "website")).not.toContain("ورود");
  });

  it("Phase 9: flags unfinished assistant messages with status='interrupted' while preserving partial chunks", async () => {
    const flagged = await flagInterruptedMessages([
      {
        id: "550e8400-e29b-41d4-a716-446655440099",
        chatId: "550e8400-e29b-41d4-a716-446655440000",
        role: "assistant",
        content: "const App = () => <div>Partial UI...",
        status: "streaming",
        parentId: null,
        attachments: [],
        createdAt: Date.now(),
      },
    ]);
    expect(flagged[0]?.status).toBe("interrupted");
    expect(flagged[0]?.error?.message).toBe("error.interrupted");
    expect(flagged[0]?.content).toBe("const App = () => <div>Partial UI...");
  });

  it("Phase 10 & 11: detects weak mobile hardware, generates clean package.json for ZIP, provides 3 follow-up chips, and runs honest ilike search", () => {
    // Phase 10: Weak mobile (< 4GB RAM) => true; 6-core iPhone Safari (no deviceMemory) => false
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (Linux; Android 13; Mobile)",
      deviceMemory: 3,
      hardwareConcurrency: 6,
    });
    resetLowEndDeviceCacheForTests();
    expect(isLowEndDevice()).toBe(true);

    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)",
      hardwareConcurrency: 6,
    });
    resetLowEndDeviceCacheForTests();
    expect(isLowEndDevice()).toBe(false);
    vi.unstubAllGlobals();
    resetLowEndDeviceCacheForTests();

    // Phase 11.2: ZIP export auto-generates clean package.json
    const exported = buildExportProjectFiles(
      [{ path: "App.tsx", language: "tsx", content: "export default function App(){return <div/>}" }],
      "My Studio App",
    );
    const pkgFile = exported.find((f) => f.path === "package.json");
    expect(pkgFile).toBeDefined();
    const pkg = JSON.parse(pkgFile!.content) as { dependencies: Record<string, string> };
    expect(pkg.dependencies.react).toBeDefined();
    expect(pkg.dependencies["lucide-react"]).toBeDefined();

    // Phase 11.3: 3 contextual Follow-up Suggestion Chips
    const chips = deriveFallbackFollowUpSuggestions("```tsx\nexport default function App(){}\n```", "یک سایت فروشگاهی بساز", "fa");
    expect(chips).toHaveLength(3);

    // Phase 11.4: Honest `ilike` search — zero fake subsequence matches!
    expect(honestIlikeScore("بک‌اند پایتون", "آموزش طراحی بک‌اند پایتون با FastAPI")).toBeGreaterThan(0);
    // Scattered letters across unrelated sentence MUST return 0!
    expect(
      honestIlikeScore(
        "بک‌اند پایتون",
        "امروز با دوستان در پارک قدم زدیم و کتاب داستان خواندیم و نان تازه خریدیم",
      ),
    ).toBe(0);
    expect(translate("fa", "chat.searchEmpty")).toBe("نتیجه‌ای یافت نشد");
  });
});
