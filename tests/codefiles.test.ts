import { describe, expect, it } from "vitest";
import { extractProjectFiles } from "../src/lib/codefiles";

describe("extractProjectFiles resilience", () => {
  it("salvages files from a reply truncated inside an unterminated fence", async () => {
    const cut = "Here is your game!\n\n```html index.html\n<!doctype html>\n<html><head><title>Half Game</title></head>\n<body><script>const x = 1;\n";
    const files = extractProjectFiles(cut);
    expect(files.length).toBe(1);
    expect(files[0]!.path).toBe("index.html");
    expect(files[0]!.content).toContain("<title>Half Game</title>");
  });

  it("treats an unterminated fence without info as HTML when the body is HTML", async () => {
    const cut = "Game incoming\n\n```\n<!doctype html>\n<html><body>partial";
    const files = extractProjectFiles(cut);
    expect(files.length).toBe(1);
    expect(files[0]!.path).toBe("index.html");
  });

  it("mounts a raw HTML document emitted without fences as index.html", async () => {
    const raw = 'Sure! Here you go:\n\n<!doctype html>\n<html><head><title>Raw Game</title></head><body><canvas></canvas><scr' + 'ipt>var a=1;</scr' + 'ipt></body></html>\n\nEnjoy!';
    const files = extractProjectFiles(raw);
    expect(files.length).toBe(1);
    expect(files[0]!.path).toBe("index.html");
    expect(files[0]!.content).toContain("<title>Raw Game</title>");
    expect(files[0]!.content).not.toContain("Enjoy!");
  });

  it("keeps the plain happy path identical for well-formed fenced blocks", async () => {
    const md = "```html index.html\n<!doctype html><html></html>\n```\n\n```css styles.css\nbody{}\n```";
    const files = extractProjectFiles(md);
    expect(files.map((f) => f.path)).toEqual(["index.html", "styles.css"]);
  });
});

describe("looksLikeWebProject (keeps project code out of the chat bubble)", () => {
  it("detects real web projects", async () => {
    const { looksLikeWebProject } = await import("../src/lib/codefiles");
    expect(looksLikeWebProject("Here you go\n\n```html\n<!doctype html>\n<html><body>Hi</body></html>\n```")).toBe(true);
    expect(looksLikeWebProject("Building…\n\n```html index.html\n")).toBe(true); // streaming, named entry file
    expect(looksLikeWebProject("```jsx src/App.jsx\nexport default () => null\n```")).toBe(true);
    expect(looksLikeWebProject("<plan>\n- hero\n</plan>")).toBe(true);
    expect(looksLikeWebProject("```html\n<div class=x></div>\n```\n```css\n.x{}\n```")).toBe(true);
    expect(looksLikeWebProject("Sure:\n<!doctype html>\n<html><head><title>T</title></head><body>" + "x".repeat(80) + "</body></html>")).toBe(true);
  });

  it("leaves ordinary answers with snippets alone", async () => {
    const { looksLikeWebProject } = await import("../src/lib/codefiles");
    expect(looksLikeWebProject("Use a button:\n\n```html\n<button>Save</button>\n```")).toBe(false);
    expect(looksLikeWebProject("```python\nprint('hi')\n```")).toBe(false);
    expect(looksLikeWebProject("```sql\nselect 1;\n```")).toBe(false);
    expect(looksLikeWebProject("Plain answer with a < comparison and no code.")).toBe(false);
    expect(looksLikeWebProject("")).toBe(false);
  });
});
