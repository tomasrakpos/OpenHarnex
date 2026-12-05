import { describe, expect, it } from "vitest";
import { extractProjectFiles, mergeProjectFileVersions } from "../src/lib/codefiles";
import type { VirtualFile } from "../src/lib/types";

const fullPage = '<!doctype html><html><body><form id="login"></form><script>function login() { return true; }</script></body></html>';
const cutPage = '<!doctype html><html><body><form id="login"></form><div id="chat"></div><script>function login() { return true; }\nfunction send(msg) {';
const file = (path: string, content: string, language = "html", partial?: boolean): VirtualFile => ({ path, language, content, ...(partial ? { partial } : {}) });

describe("a reply that was cut off inside a file", () => {
  it("flags the unfinished file as partial", () => {
    const files = extractProjectFiles(`Here you go.\n\n\`\`\`html index.html\n${cutPage}`);
    expect(files).toHaveLength(1);
    expect(files[0]!.partial).toBe(true);
  });
  it("does not flag a complete file whose closing fence was forgotten", () => {
    const files = extractProjectFiles(`Here you go.\n\n\`\`\`html index.html\n${fullPage}`);
    expect(files[0]!.partial).toBeUndefined();
  });
  it("does not flag anything when every fence is closed", () => {
    const files = extractProjectFiles(`\`\`\`html index.html\n${fullPage}\n\`\`\`\nDone.`);
    expect(files.every((f) => !f.partial)).toBe(true);
  });
});

describe("merging a turn into the current project", () => {
  it("keeps the earlier complete page when the new version is cut off (no more blank previews)", () => {
    const merged = mergeProjectFileVersions([file("index.html", fullPage)], [file("index.html", cutPage, "html", true)]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.content).toBe(fullPage);
  });

  it("still takes a complete new version", () => {
    const next = fullPage.replace("login()", "signIn()");
    const merged = mergeProjectFileVersions([file("index.html", fullPage)], [file("index.html", next)]);
    expect(merged[0]!.content).toBe(next);
  });

  it("uses a cut-off file when it is all there is (the first thing the model wrote)", () => {
    const merged = mergeProjectFileVersions([], [file("index.html", cutPage, "html", true)]);
    expect(merged[0]!.content).toBe(cutPage);
    expect(merged[0]!.partial).toBe(true);
  });

  it("a cut-off earlier version is replaced by a complete one", () => {
    const merged = mergeProjectFileVersions([file("index.html", cutPage, "html", true)], [file("index.html", fullPage)]);
    expect(merged[0]!.content).toBe(fullPage);
    expect(merged[0]!.partial).toBeUndefined();
  });

  it("in a multi-file turn only the cut-off file is kept back", () => {
    const merged = mergeProjectFileVersions(
      [file("index.html", fullPage), file("app.js", "function a() {}", "javascript"), file("styles.css", "body{margin:0}", "css")],
      [file("styles.css", "body{margin:0;color:red}", "css"), file("app.js", "function a() {\n  if (x) {", "javascript", true)],
    );
    const byPath = Object.fromEntries(merged.map((f) => [f.path, f.content]));
    expect(byPath["styles.css"]).toBe("body{margin:0;color:red}");
    expect(byPath["app.js"]).toBe("function a() {}");
    expect(byPath["index.html"]).toBe(fullPage);
  });

  it("a cut-off page does not make the other files look unreferenced", () => {
    const previous = [file("index.html", '<html><link href="styles.css"><script src="app.js"></script></html>'), file("styles.css", "a{}", "css"), file("app.js", "x()", "javascript")];
    const merged = mergeProjectFileVersions(previous, [file("index.html", "<!doctype html><html><body>cut", "html", true)]);
    expect(merged.map((f) => f.path).sort()).toEqual(["app.js", "index.html", "styles.css"]);
  });
});
