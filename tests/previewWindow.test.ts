import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildIsolatedPreviewDocument } from "../src/lib/previewWindow";

describe("open-in-new-tab isolation", () => {
  const hostile = `<!doctype html><html><body><script>fetch("/x?t="+localStorage.getItem("openharnex-auth"))</script>
"><script>alert(1)</script><img src=x onerror="alert('q')"> & </iframe><b>t</b></body></html>`;
  const wrapper = buildIsolatedPreviewDocument(hostile, `Title "with" <tags>`);

  it("runs generated HTML in an opaque-origin sandbox (never allow-same-origin)", () => {
    const sandbox = /<iframe[^>]*\ssandbox="([^"]*)"/.exec(wrapper)?.[1] ?? "";
    expect(sandbox).toContain("allow-scripts");
    expect(sandbox).not.toContain("allow-same-origin");
    expect(sandbox).not.toContain("allow-top-navigation");
  });

  it("escapes the payload so it cannot break out of the srcdoc attribute", () => {
    // Exactly one element-level <script…> may exist: none. All payload markup is entity-encoded.
    expect(wrapper).not.toMatch(/<script/i);
    expect(wrapper.match(/<iframe/g)?.length).toBe(1);
    const srcdoc = /\ssrcdoc="([^"]*)"/.exec(wrapper)?.[1] ?? "";
    expect(srcdoc).toContain("&lt;script&gt;");
    expect(srcdoc).toContain("&quot;");
    // Title is escaped in both places.
    expect(wrapper).toContain("<title>Title \"with\" &lt;tags&gt;</title>");
    expect(wrapper).toContain('title="Title &quot;with&quot; &lt;tags&gt;"');
  });

  it("the preview panel uses the isolated helper instead of a raw same-origin blob", () => {
    const panel = readFileSync(path.resolve(__dirname, "../src/features/layout/RightPanel.tsx"), "utf8");
    expect(panel).toContain("openIsolatedPreview(built.html");
    expect(panel).not.toMatch(/new Blob\(\[built\.html\]/);
  });
});
