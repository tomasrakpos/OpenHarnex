/**
 * B4 — Incremental edits, not file sprawl.
 *
 * Acceptance (audit v2 §5.3 B4): a follow-up edit must modify EXISTING files.
 * One login page must never accumulate styles.css, styles-2.css … styles-9.css.
 * These tests reproduce the reported sprawl and pin the root fixes:
 *   1. duplicate explicit paths inside one reply overwrite (newest wins);
 *   2. unnamed same-language fragments never mint `-N` siblings;
 *   3. a model-emitted `styles-N.css` is redirected onto the existing base file;
 *   4. an empty re-emission never wipes a good file;
 *   5. genuinely distinct files stay distinct.
 */
import { describe, expect, it } from "vitest";
import {
  extractProjectFiles,
  extractStreamingProjectFiles,
  mergeProjectFileVersions,
} from "../src/lib/codefiles";
import type { VirtualFile } from "../src/lib/types";

const file = (path: string, content: string, language = "css"): VirtualFile => ({
  path,
  language,
  content,
});

describe("B4: duplicate paths inside one reply overwrite instead of renaming", () => {
  it("two explicit styles.css blocks produce ONE styles.css with the newest content", () => {
    const md = [
      "```css styles.css",
      "body { color: red; }",
      "```",
      "",
      "Updating the palette:",
      "",
      "```css styles.css",
      "body { color: blue; }",
      "```",
    ].join("\n");
    const files = extractProjectFiles(md);
    expect(files.map((f) => f.path)).toEqual(["styles.css"]);
    expect(files[0]!.content).toContain("blue");
    expect(files[0]!.content).not.toContain("red");
  });

  it("a re-emitted index.html replaces the earlier partial document", () => {
    const md = [
      "```html index.html",
      "<!doctype html><html><body>v1</body></html>",
      "```",
      "```html index.html",
      "<!doctype html><html><body>v2</body></html>",
      "```",
    ].join("\n");
    const files = extractProjectFiles(md);
    expect(files.map((f) => f.path)).toEqual(["index.html"]);
    expect(files[0]!.content).toContain("v2");
  });

  it("unnamed CSS fragments merge into one styles.css (additive), never styles-2.css", () => {
    const md = ["```css", ".a { color: red; }", "```", "```css", ".b { color: blue; }", "```"].join("\n");
    const files = extractProjectFiles(md);
    expect(files.map((f) => f.path)).toEqual(["styles.css"]);
    expect(files[0]!.content).toContain(".a");
    expect(files[0]!.content).toContain(".b");
  });

  it("streaming extraction applies the same overwrite rule mid-stream", () => {
    const md = [
      "```css styles.css",
      ".old {}",
      "```",
      "```css styles.css",
      ".new {}",
    ].join("\n"); // second fence still open
    const { files, inProgressFile } = extractStreamingProjectFiles(md);
    expect(files.map((f) => f.path)).toEqual(["styles.css"]);
    expect(files[0]!.content).toContain(".new");
    expect(inProgressFile).toBe("styles.css");
  });
});

describe("B4: model-emitted styles-N.css is redirected onto the existing base file", () => {
  it("within one reply: styles.css + styles-2.css collapse to styles.css (newest wins)", () => {
    const md = [
      "```css styles.css",
      ".base {}",
      "```",
      "```css styles-2.css",
      ".extra {}",
      "```",
    ].join("\n");
    const files = extractProjectFiles(md);
    expect(files.map((f) => f.path)).toEqual(["styles.css"]);
    expect(files[0]!.content).toContain(".extra");
  });

  it("across turns: an edit that emits styles-9.css updates styles.css and keeps the file count stable", () => {
    const previous: VirtualFile[] = [
      file("index.html", '<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><form>Login</form></body></html>', "html"),
      file("styles.css", ".form {}"),
      file("script.js", "console.log('hi');", "javascript"),
    ];
    const next: VirtualFile[] = [file("styles-9.css", ".form { color: red; }")];
    const merged = mergeProjectFileVersions(previous, next);
    expect(merged.map((f) => f.path).sort()).toEqual(["index.html", "script.js", "styles.css"]);
    expect(merged.find((f) => f.path === "styles.css")!.content).toContain("color: red");
  });

  it("a -N file with NO existing base keeps its own name (legitimate distinct file)", () => {
    const previous: VirtualFile[] = [file("styles.css", ".a {}")];
    const next: VirtualFile[] = [file("theme-2.css", ".b {}")];
    const merged = mergeProjectFileVersions(previous, next);
    expect(merged.map((f) => f.path).sort()).toEqual(["styles.css", "theme-2.css"]);
  });
});

describe("B4: no-empty-file guarantee", () => {
  it("an empty re-emission never wipes a good file in the same reply", () => {
    const md = [
      "```css styles.css",
      ".good { color: red; }",
      "```",
      "```css styles.css",
      "",
      "```",
    ].join("\n");
    const files = extractProjectFiles(md);
    expect(files.map((f) => f.path)).toEqual(["styles.css"]);
    expect(files[0]!.content).toContain(".good");
  });

  it("an empty next-turn file never wipes the previous project file", () => {
    const previous: VirtualFile[] = [file("styles.css", ".good {}")];
    const next: VirtualFile[] = [file("styles.css", "   \n  ")];
    const merged = mergeProjectFileVersions(previous, next);
    expect(merged.find((f) => f.path === "styles.css")!.content).toContain(".good");
  });
});

describe("B4: genuinely distinct files stay distinct", () => {
  it("a simple page keeps exactly index.html + styles.css + script.js across an edit", () => {
    const previous: VirtualFile[] = [
      file("index.html", "<!doctype html><html><body>Login</body></html>", "html"),
      file("styles.css", ".a {}"),
      file("script.js", "1;", "javascript"),
    ];
    const next: VirtualFile[] = [file("styles.css", ".a { color: blue; }")];
    const merged = mergeProjectFileVersions(previous, next);
    expect(merged).toHaveLength(3);
    expect(merged.map((f) => f.path)).toEqual(["index.html", "styles.css", "script.js"]);
    expect(merged[1]!.content).toContain("blue");
  });

  it("user-requested extra files with distinct names are preserved", () => {
    const md = [
      "```html index.html",
      "<!doctype html><html><body>x</body></html>",
      "```",
      "```css styles.css",
      ".a {}",
      "```",
      "```css dark-theme.css",
      ".dark {}",
      "```",
    ].join("\n");
    const files = extractProjectFiles(md);
    expect(files.map((f) => f.path)).toEqual(["index.html", "styles.css", "dark-theme.css"]);
  });
});