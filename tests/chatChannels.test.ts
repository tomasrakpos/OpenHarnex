/**
 * B3 — Strict separation of channels, enforced in the SERVER stream parser.
 *
 * The reported leak (audit v2 §5.1.3): internal planning prose reached the chat
 * bubble — "That's a lot in styles-8; maybe split: keep styles-8 for control,
 * and add new styles-9.css ... Now write the actual HTML content ... Let me now
 * write the password field ..." — plus raw HTML/CSS. The client sanitizer only
 * strips LEADING scratchpad, so mid-stream planning between file blocks leaked.
 *
 * `createChatChannelFilter` is the shared incremental filter the server applies
 * to every content delta before it leaves the edge. File fences pass through
 * untouched (the Studio extracts them); planning/reasoning prose is dropped;
 * user-facing prose (Persian immediately, clean English per line) is kept.
 */
import { describe, expect, it } from "vitest";
import { createChatChannelFilter } from "../src/lib/chatChannels";

/** The exact leaked planning text from the acceptance spec. */
const LEAK_LINE_1 =
  "That's a lot in styles-8; maybe split: keep styles-8 for control, and add new styles-9.css for the form.";
const LEAK_LINE_2 = "Now write the actual HTML content for the login page.";
const LEAK_LINE_3 = "Let me now write the password field and the submit button.";

function runFilter(chunks: string[], buildMode: boolean): string {
  const filter = createChatChannelFilter({ buildMode });
  let out = "";
  for (const chunk of chunks) out += filter.push(chunk);
  out += filter.flush();
  return out;
}

describe("B3: the exact reported leak never reaches the bubble", () => {
  it("drops the leaked planning lines between file blocks and keeps the files + Persian answer", () => {
    const chunks = [
      "حتماً، فرم لاگین را می‌سازم.\n",
      "```css styles.css\n.form { display: grid; }\n```\n",
      LEAK_LINE_1 + "\n",
      LEAK_LINE_2 + "\n",
      "```html index.html\n<!doctype html><html><body><form>Login</form></body></html>\n```\n",
      LEAK_LINE_3 + "\n",
      "فرم لاگین آماده است.\n",
    ];
    const out = runFilter(chunks, true);
    expect(out).not.toContain("styles-8");
    expect(out).not.toContain("styles-9");
    expect(out).not.toContain("Now write the actual HTML");
    expect(out).not.toContain("Let me now write the password field");
    expect(out).toContain("حتماً، فرم لاگین را می‌سازم.");
    expect(out).toContain("فرم لاگین آماده است.");
    expect(out).toContain("```css styles.css\n.form { display: grid; }\n```");
    expect(out).toContain("<form>Login</form>");
  });

  it("drops planning prose that comes BEFORE the first file block too", () => {
    const out = runFilter(
      [LEAK_LINE_2 + "\n", "```html index.html\n<!doctype html><html><body>Hi</body></html>\n```\n"],
      true,
    );
    expect(out).not.toContain("Now write");
    expect(out).toContain("<body>Hi</body>");
  });

  it("every intermediate streamed delta stays clean (no planning prefix flashes)", () => {
    const filter = createChatChannelFilter({ buildMode: true });
    const deltas: string[] = [];
    const text = LEAK_LINE_1 + "\n" + "فرم آماده است.\n";
    // Feed character by character: the worst case for chunk splitting.
    for (const ch of text) deltas.push(filter.push(ch));
    deltas.push(filter.flush());
    const joined = deltas.join("");
    expect(joined).not.toContain("styles-8");
    expect(joined).not.toContain("That's a lot");
    expect(joined).toContain("فرم آماده است.");
    // No individual delta ever contained a planning fragment.
    for (const d of deltas) {
      expect(d).not.toMatch(/styles-8|That's a lot|maybe split/i);
    }
  });
});

describe("B3: markers split across SSE chunks", () => {
  it("a fence marker split as `` + ` still passes the file through intact", () => {
    const out = runFilter(["``", "`css styles.css\n.a{}\n``", "`\n", "سلام\n"], true);
    expect(out).toContain("```css styles.css\n.a{}\n```");
    expect(out).toContain("سلام");
  });

  it("a <think> tag split across chunks is dropped entirely", () => {
    const out = runFilter(["<thi", "nk>internal deliberation here</thi", "nk>سلام دوست من\n"], true);
    expect(out).not.toContain("internal deliberation");
    expect(out).not.toContain("<think>");
    expect(out).toContain("سلام دوست من");
  });

  it("an unclosed <think> block swallows the rest (never leaks)", () => {
    const out = runFilter(["سلام\n<think>still thinking about the password field"], true);
    expect(out).toContain("سلام");
    expect(out).not.toContain("password field");
  });

  it("a think block in the MIDDLE of prose is removed, surrounding prose kept", () => {
    const out = runFilter(["第一段答复。\n", "<thinking>secret plan</thinking>", "第二段答复。\n"], true);
    expect(out).not.toContain("secret plan");
    expect(out).toContain("第一段答复。");
    expect(out).toContain("第二段答复。");
  });
});

describe("B3: file channel integrity", () => {
  it("an unterminated fence at stream end passes through (client salvages the partial file)", () => {
    const out = runFilter(["```html index.html\n<!doctype html><html><body>partial"], true);
    expect(out).toContain("```html index.html\n<!doctype html><html><body>partial");
  });

  it("fence content that mentions planning words is NEVER filtered (it is code)", () => {
    const code = "```js script.js\n// Let me now write the password field\nconst x = 'styles-8';\n```";
    const out = runFilter([code + "\n"], true);
    expect(out).toContain("// Let me now write the password field");
    expect(out).toContain("const x = 'styles-8';");
  });

  it("nested backticks inside a fence close it at the first ``` (same rule as the client extractor)", () => {
    const out = runFilter(["```html index.html\n<div>a</div>\n```\n"], true);
    expect(out).toBe("```html index.html\n<div>a</div>\n```\n");
  });
});

describe("B3: user-facing prose is preserved and streams live", () => {
  it("Persian prose streams immediately in build mode (no per-line hold)", () => {
    const filter = createChatChannelFilter({ buildMode: true });
    const first = filter.push("سلام! ");
    expect(first).toBe("سلام! ");
    const second = filter.push("چطور می‌تونم کمکت کنم؟");
    expect(second).toBe("چطور می‌تونم کمکت کنم؟");
    filter.flush();
  });

  it("a normal English chat answer streams through in chat mode", () => {
    const out = runFilter(["The useEffect hook runs after render.", " It is useful for side effects."], false);
    expect(out).toBe("The useEffect hook runs after render. It is useful for side effects.");
  });

  it("leading scratchpad in chat mode is dropped, the real answer kept", () => {
    const out = runFilter(["Let me analyze the user's request carefully.\n", "The answer is 42.\n"], false);
    expect(out).not.toContain("Let me analyze");
    expect(out).toContain("The answer is 42.");
  });

  it("an ambiguous short prefix is held while streaming, then released intact at flush", () => {
    const filter = createChatChannelFilter({ buildMode: false });
    const early = filter.push("The");
    expect(early).toBe(""); // could still become "The user says..."
    const rest = filter.push(" quick brown fox");
    expect(rest).toContain("quick brown fox");
    expect(filter.flush()).toBe("");
  });

  it("a clean English summary after a build is kept", () => {
    const out = runFilter(
      ["```css styles.css\n.a{}\n```\n", "Done! The login form is ready.\n"],
      true,
    );
    expect(out).toContain("Done! The login form is ready.");
  });

  it("status, plan and suggestion tags pass through for the client to render/hide", () => {
    const out = runFilter(
      [
        "<status>در حال ساخت فرم…</status>\n",
        "<plan>\n- structure\n- styles\n</plan>\n",
        "```html index.html\n<!doctype html><html><body>x</body></html>\n```\n",
        '<openbeni-suggestions>["dark mode","contact form"]</openbeni-suggestions>\n',
      ],
      true,
    );
    expect(out).toContain("<status>در حال ساخت فرم…</status>");
    expect(out).toContain("<plan>");
    expect(out).toContain('<openbeni-suggestions>["dark mode","contact form"]</openbeni-suggestions>');
  });
});

describe("B3: continuation of a suppressed planning run", () => {
  it("bulleted rule lists right after a planning line are dropped in build mode", () => {
    const out = runFilter(
      [
        "Let me plan the stylesheet split:\n",
        "- keep styles-8 for control\n",
        "- add styles-9 for the form\n",
        "```css styles.css\n.a{}\n```\n",
        "آماده است.\n",
      ],
      true,
    );
    expect(out).not.toContain("keep styles-8");
    expect(out).not.toContain("add styles-9");
    expect(out).toContain("آماده است.");
    expect(out).toContain(".a{}");
  });

  it("empty input yields empty output", () => {
    expect(runFilter([], true)).toBe("");
    expect(runFilter(["", ""], false)).toBe("");
  });
});