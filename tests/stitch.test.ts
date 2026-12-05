import { describe, expect, it } from "vitest";
import { stitchContinuation } from "../src/lib/stitch";
import { createStreamSafetySanitizer } from "../src/lib/streamSanitizer";
import { extractProjectFiles } from "../src/lib/codefiles";

const SEED = "Added the chat room.\n\n```html index.html\n<!doctype html><html><body>\n<script>\nfunction send(msg) {\n  if (!msg) {";
const REST = "\n    return;\n  }\n  log(msg);\n}\n</script></body></html>\n```\nDone.";

describe("stitchContinuation", () => {
  it("leaves a clean continuation exactly as it is", () => {
    expect(stitchContinuation(SEED, REST)).toBe(REST);
  });

  it("removes a restated last line", () => {
    const restated = "function send(msg) {\n  if (!msg) {" + REST;
    expect(stitchContinuation(SEED, restated)).toBe(REST);
  });

  it("removes a code fence opener that was repeated while the file was still open", () => {
    expect(stitchContinuation(SEED, "```html index.html\n" + REST)).toBe(REST);
    expect(stitchContinuation(SEED, "\n```html\n" + REST)).toBe(REST);
  });

  it("keeps a fence when the earlier text had closed all of its code blocks", () => {
    const closed = "Here is a file:\n```js\nlet a = 1;\n```\nAnd another:";
    const next = "\n```css styles.css\nbody{margin:0}\n```";
    expect(stitchContinuation(closed, next)).toBe(next);
  });

  it("does not eat a short, legitimate repeat (two closing tags in a row)", () => {
    const seed = "<div>\n<div>\n  text\n</div>\n";
    expect(stitchContinuation(seed, "</div>\n</body>")).toBe("</div>\n</body>");
  });

  it("works when the continuation is empty", () => {
    expect(stitchContinuation(SEED, "")).toBe("");
  });
});

describe("the seeded sanitizer (what every stream uses when carrying a reply on)", () => {
  it("produces one clean file from the two pieces, even when the model restates and reopens", () => {
    const sanitizer = createStreamSafetySanitizer(SEED);
    let visible = "";
    // The model restates its last line and reopens the code block, in small chunks like a real stream.
    const text = "```html index.html\nfunction send(msg) {\n  if (!msg) {" + REST;
    for (let i = 0; i < text.length; i += 13) visible = sanitizer.push(text.slice(i, i + 13));
    const final = sanitizer.finalize(text);
    expect(final).toBe(SEED + REST);
    expect(visible.length).toBeLessThanOrEqual(final.length);
    const files = extractProjectFiles(final);
    expect(files).toHaveLength(1);
    expect(files[0]!.content).toContain("log(msg);");
    expect(files[0]!.content.match(/function send/g)).toHaveLength(1);
    expect(files[0]!.partial).toBeUndefined();
  });

  it("a short continuation that ends before the comparison window is not lost", () => {
    const sanitizer = createStreamSafetySanitizer(SEED);
    sanitizer.push("\n    return;");
    expect(sanitizer.finalize("\n    return;")).toBe(`${SEED}\n    return;`);
  });

  it("a first message (no seed) is not delayed or changed", () => {
    const sanitizer = createStreamSafetySanitizer();
    expect(sanitizer.push("```html index.html\n<p>hi</p>")).toContain("<p>hi</p>");
  });
});
