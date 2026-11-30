import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildPreviewHtml } from "@/lib/previewHtml";

const ROOT = path.resolve(__dirname, "..");

describe("Live preview watchdog false-timeout prevention", () => {
  it("injects immediate interactive/rendered-DOM PREVIEW_READY + __ohPreviewPing responder and non-blocking Google Fonts into HTML login forms", () => {
    const built = buildPreviewHtml([
      {
        path: "index.html",
        language: "html",
        content:
          '<!doctype html><html lang="fa" dir="rtl"><head><link href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;700&display=swap" rel="stylesheet"></head><body><form><input type="email" /><button>ورود</button></form></body></html>',
      },
    ]);
    expect(built.runnable).toBe(true);
    expect(built.html).toContain("PREVIEW_READY");
    expect(built.html).toContain("__ohPreviewPing");
    expect(built.html).toContain("hasRenderedDom");
    expect(built.html).toContain("readystatechange");
    expect(built.html).toContain('media="print" onload="this.media=\'all\'"');
  });

  it("keeps Google Fonts non-render-blocking in React JSX/TSX live previews", () => {
    const built = buildPreviewHtml([
      {
        path: "App.tsx",
        language: "tsx",
        content: "export default function App() { return <form><button>ورود</button></form>; }",
      },
    ]);
    expect(built.runnable).toBe(true);
    expect(built.html).toContain("__ohPreviewPing");
    expect(built.html).toContain('media="print" onload="this.media=\'all\'"');
  });

  it("remembers already-loaded iframe documents across isStreamingActive -> false transitions in RightPanel", () => {
    const panelSrc = fs.readFileSync(
      path.join(ROOT, "src/features/layout/RightPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).toContain("if (readyDocKeyRef.current === iframeDocKey)");
    expect(panelSrc).toContain("__ohPreviewPing: true");
    expect(panelSrc).toContain("markIframeReady()");
  });
});
