import { describe, expect, it } from "vitest";
import { createChatChannelFilter, filterChatText } from "../src/lib/chatChannels";
import { validateChatRequest } from "../functions/api/_lib/serverChat";

// Code that happens to read like planning prose to the server's chat filter.
const CODE = "    let me = 1;\n    Now add the handler();\n    first, let it run();\n}\n";

function run(text: string, startInFence: boolean, chunk = 7): string {
  const filter = createChatChannelFilter({ buildMode: true, startInFence });
  let out = "";
  for (let i = 0; i < text.length; i += chunk) out += filter.push(text.slice(i, i + chunk));
  return out + filter.flush();
}

describe("the server filter when a reply is carried on inside a code block", () => {
  it("without the hint, resumed code is mistaken for prose and loses lines (why the hint exists)", () => {
    const out = run(`${CODE}\`\`\`\nDone.`, false);
    expect(out).not.toContain("Now add the handler();");
  });

  it("with the hint, the code passes through untouched until the block closes", () => {
    const out = run(`${CODE}\`\`\`\nDone.`, true);
    expect(out).toBe(`${CODE}\`\`\`\nDone.`);
  });

  it("with the hint, prose after the closing fence is filtered as usual", () => {
    const out = run(`${CODE}\`\`\`\nLet me now explain what I did.\nThe chat room is added.`, true);
    expect(out).toContain("The chat room is added.");
    expect(out).not.toContain("Let me now explain");
  });

  it("does not change a normal reply (no hint)", () => {
    const reply = "Added it.\n\n```html index.html\n<p>Now add this</p>\n```\n";
    expect(filterChatText(reply, { buildMode: true })).toBe(reply);
  });

  it("is chunk-invariant", () => {
    const text = `${CODE}\`\`\`\nDone.`;
    expect(run(text, true, 1)).toBe(run(text, true, 1000));
  });
});

describe("the request flag", () => {
  const base = { model: "m", messages: [{ role: "user", content: "hi" }], stream: true };
  it("is read from the body and defaults to false", () => {
    const withFlag = validateChatRequest({ ...base, continueInFence: true });
    const without = validateChatRequest(base);
    expect(withFlag.ok && withFlag.continueInFence).toBe(true);
    expect(without.ok && without.continueInFence).toBe(false);
  });
  it("only an explicit true counts", () => {
    const odd = validateChatRequest({ ...base, continueInFence: "yes" });
    expect(odd.ok && odd.continueInFence).toBe(false);
  });
});
