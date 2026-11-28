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
