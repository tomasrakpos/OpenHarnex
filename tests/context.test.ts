import { describe, expect, it } from "vitest";
import {
  DEFAULT_TOTAL_BUDGET,
  HISTORY_HEADER,
  MESSAGE_SOFT_LIMIT,
  MIN_TOTAL_BUDGET,
  SNAPSHOT_HEADER,
  buildProjectHistory,
  buildProjectSnapshotText,
  contextBudget,
  pathsTouchedByLastAnswer,
  slimAssistantCodeBlocks,
  splitForMessageCap,
} from "../src/lib/context";
import type { VirtualFile } from "../src/lib/types";

const file = (path: string, size: number, language = "html"): VirtualFile => ({ path, language, content: `// ${path}\n${"x".repeat(size)}` });
const reply = (files: Array<[string, string]>) => `Done.\n\n${files.map(([p, c]) => `\`\`\`html ${p}\n${c}\n\`\`\``).join("\n\n")}`;

describe("contextBudget", () => {
  it("an unknown model gets the usual budget", () => {
    expect(contextBudget(undefined).total).toBe(DEFAULT_TOTAL_BUDGET);
    expect(contextBudget(0).total).toBe(DEFAULT_TOTAL_BUDGET);
  });
  it("a small window gets a small budget (never below the floor), a huge one is capped", () => {
    expect(contextBudget(8_000).total).toBe(MIN_TOTAL_BUDGET);
    expect(contextBudget(48_000).total).toBeGreaterThan(MIN_TOTAL_BUDGET);
    expect(contextBudget(48_000).total).toBeLessThan(DEFAULT_TOTAL_BUDGET);
    expect(contextBudget(1_000_000).total).toBe(DEFAULT_TOTAL_BUDGET);
  });
  it("the snapshot is a bounded share of the budget", () => {
    for (const window of [undefined, 8_000, 32_000, 128_000]) {
      const budget = contextBudget(window);
      expect(budget.snapshot).toBeLessThanOrEqual(budget.total);
      expect(budget.snapshot).toBeGreaterThanOrEqual(16_000);
    }
  });
});

describe("buildProjectHistory", () => {
  const thread = [
    { role: "user", content: "Design a login form" },
    { role: "assistant", content: reply([["index.html", "<form></form>"]]) },
    { role: "user", content: "after the login form add a chat room" },
    { role: "assistant", content: reply([["index.html", "<form></form><div id=chat></div>"], ["chat.js", "x()"]]) },
    { role: "user", content: "this is a white page, fix it" },
  ];

  it("lists what was asked and which files each answer wrote, and leaves out the request being answered", () => {
    const text = buildProjectHistory(thread);
    expect(text.startsWith(HISTORY_HEADER)).toBe(true);
    expect(text).toContain('1. "Design a login form" → wrote index.html');
    expect(text).toContain('2. "after the login form add a chat room" → wrote index.html, chat.js');
    expect(text).not.toContain("white page");
  });

  it("says when a request got no answer, or only a text answer", () => {
    const text = buildProjectHistory([
      { role: "user", content: "build a shop" },
      { role: "assistant", content: "" },
      { role: "user", content: "what is a flexbox?" },
      { role: "assistant", content: "A layout model." },
      { role: "user", content: "now fix it" },
    ]);
    expect(text).toContain("no answer yet");
    expect(text).toContain("answered in text");
  });

  it("is empty when nothing came before the current request", () => {
    expect(buildProjectHistory([{ role: "user", content: "hello" }])).toBe("");
  });

  it("when it is too long to list, keeps the first request (what the project is for) and the most recent ones", () => {
    const long: Array<{ role: string; content: string }> = [];
    for (let i = 1; i <= 20; i += 1) {
      long.push({ role: "user", content: `request ${i}` }, { role: "assistant", content: "ok" });
    }
    long.push({ role: "user", content: "current" });
    const text = buildProjectHistory(long, 12);
    expect(text).toContain('1. "request 1"');
    expect(text).toContain("(8 requests in between not listed)");
    expect(text).toContain('10. "request 10"');
    expect(text).toContain('20. "request 20"');
    expect(text).not.toContain('"request 2"');
    expect(text).not.toContain('"request 9"');
  });

  it("shortens a very long request", () => {
    const text = buildProjectHistory([{ role: "user", content: "a".repeat(2_000) }, { role: "assistant", content: "ok" }, { role: "user", content: "b" }]);
    expect(text.length).toBeLessThan(400);
  });
});

describe("buildProjectSnapshotText", () => {
  it("shows every file in full when they fit", () => {
    const files = [file("index.html", 3_000), file("styles.css", 2_000, "css"), file("app.js", 4_000, "javascript")];
    const text = buildProjectSnapshotText(files, { budget: 40_000 })!;
    expect(text.startsWith(SNAPSHOT_HEADER)).toBe(true);
    for (const f of files) expect(text).toContain(f.content);
    expect(text).not.toContain("outline");
  });

  it("when the budget is tight, no file ever disappears: the ones being edited are in full, the rest are outlines", () => {
    const files = [file("index.html", 12_000), file("styles.css", 9_000, "css"), file("app.js", 9_000, "javascript"), file("chat.js", 9_000, "javascript")];
    const text = buildProjectSnapshotText(files, { budget: 25_000, recent: new Set(["chat.js"]) })!;
    for (const f of files) expect(text).toContain(f.path); // nothing silently missing
    expect(text).toContain(files[3]!.content); // the file the last answer touched
    expect(text).toContain(files[0]!.content); // the entry file
    expect(text).not.toContain(files[1]!.content);
    expect(text).not.toContain(files[2]!.content);
    expect(text).toContain("styles.css (outline");
    expect(text).toContain("app.js (outline");
    expect(text).toContain("shown as an outline only");
    expect(text.length).toBeLessThan(35_000);
  });

  it("when only one of them fits, the file that was just edited wins over the entry file", () => {
    const files = [file("index.html", 12_000), file("chat.js", 9_000, "javascript")];
    const text = buildProjectSnapshotText(files, { budget: 12_000, recent: new Set(["chat.js"]) })!;
    expect(text).toContain(files[1]!.content);
    expect(text).not.toContain(files[0]!.content);
    expect(text).toContain("index.html (outline");
  });

  it("a file the request names is shown in full", () => {
    const files = [file("index.html", 6_000), file("theme.css", 8_000, "css"), file("other.css", 8_000, "css")];
    const text = buildProjectSnapshotText(files, { budget: 15_000, request: "make the colours in theme.css warmer" })!;
    expect(text).toContain(files[1]!.content);
    expect(text).toContain("other.css (outline");
  });

  it("a single file bigger than the budget is still shown in full (the model must see what it edits)", () => {
    const text = buildProjectSnapshotText([file("index.html", 30_000)], { budget: 10_000 })!;
    expect(text).toContain("x".repeat(30_000));
  });

  it("puts the project history right under the header", () => {
    const text = buildProjectSnapshotText([file("index.html", 100)], { budget: 10_000, history: `${HISTORY_HEADER}\n1. "a" → wrote index.html` })!;
    expect(text.indexOf(HISTORY_HEADER)).toBeGreaterThan(text.indexOf(SNAPSHOT_HEADER));
    expect(text.indexOf(HISTORY_HEADER)).toBeLessThan(text.indexOf("```html index.html"));
  });

  it("is null for an empty project", () => {
    expect(buildProjectSnapshotText([], { budget: 10_000 })).toBeNull();
  });
});

describe("splitForMessageCap", () => {
  const codeText = (lines: number) => `intro line\n\`\`\`js app.js\n${Array.from({ length: lines }, (_, i) => `const value${i} = ${i}; // padding padding padding`).join("\n")}\n\`\`\`\nafter`;

  it("leaves a short text alone", () => {
    expect(splitForMessageCap("short", 100)).toEqual(["short"]);
  });

  it("splits a long text into parts that each stay under the limit", () => {
    const text = codeText(2_000);
    const parts = splitForMessageCap(text, 6_000);
    expect(parts.length).toBeGreaterThan(5);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(6_000);
  });

  it("never leaves a code block open at the end of a part", () => {
    const parts = splitForMessageCap(codeText(2_000), 6_000);
    for (const part of parts) expect((part.match(/```/g) ?? []).length % 2).toBe(0);
  });

  it("loses no line of code", () => {
    const text = codeText(500);
    const joined = splitForMessageCap(text, 5_000).join("\n");
    for (let i = 0; i < 500; i += 1) expect(joined).toContain(`const value${i} = ${i};`);
  });

  it("cuts a single enormous line (minified code) instead of looping or overflowing", () => {
    const parts = splitForMessageCap(`x${"y".repeat(50_000)}`, 6_000);
    expect(parts.length).toBeGreaterThan(7);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(6_000);
  });

  it("the default limit stays under the server's 32,000", () => {
    expect(MESSAGE_SOFT_LIMIT).toBeLessThan(32_000);
  });
});

describe("slimAssistantCodeBlocks", () => {
  const big = "y".repeat(2_000);
  it("replaces big closed blocks and keeps the prose and small blocks", () => {
    const out = slimAssistantCodeBlocks(`Intro.\n\`\`\`html index.html\n${big}\n\`\`\`\nSmall: \`\`\`js\nlet a;\n\`\`\`\nOutro.`);
    expect(out).not.toContain(big);
    expect(out).toContain("Intro.");
    expect(out).toContain("Outro.");
    expect(out).toContain("let a;");
    expect(out).toContain("code omitted here");
    expect(out).toContain("```html index.html");
  });
  it("also replaces the unfinished block at the end of a reply that was cut off", () => {
    const out = slimAssistantCodeBlocks(`Added it.\n\`\`\`html index.html\n<!doctype html>${big}`);
    expect(out).not.toContain(big);
    expect(out).toContain("Added it.");
    expect((out.match(/```/g) ?? []).length % 2).toBe(0);
  });
  it("leaves a reply without code alone", () => {
    expect(slimAssistantCodeBlocks("Just words.")).toBe("Just words.");
  });
});

describe("pathsTouchedByLastAnswer", () => {
  it("returns the files of the most recent answer that had any", () => {
    const touched = pathsTouchedByLastAnswer([
      { role: "assistant", content: reply([["old.html", "a"]]) },
      { role: "user", content: "x" },
      { role: "assistant", content: reply([["a.js", "b"], ["b.css", "c"]]) },
      { role: "assistant", content: "just text" },
    ]);
    expect([...touched].sort()).toEqual(["a.js", "b.css"]);
  });
});
