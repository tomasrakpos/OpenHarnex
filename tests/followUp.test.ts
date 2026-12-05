import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { conversationHasProject, inferProjectCategory, isIterativeProjectTurn, latestUserRequest } from "../src/lib/followUp";
import { createNodeSkillReader, injectSkillSystemPrompt, resolveSkillExecution, type ClassifierCaller } from "../functions/api/_lib/skills";

const nodeReader = createNodeSkillReader(path.resolve(process.cwd(), "skills"));
const reply = (path: string, body = "<p>hi</p>") => `Done.\n\n\`\`\`html ${path}\n<!doctype html><html><body>${body}</body></html>\n\`\`\``;

const withProject = (request: string) => [
  { role: "user", content: "Design a login form" },
  { role: "assistant", content: reply("index.html") },
  { role: "user", content: request },
];

describe("isIterativeProjectTurn: an edit of a project that already exists", () => {
  it.each([
    "after the login form add a chat room",
    "this is a white page, please fix it",
    "make the send button green",
    "add a new section for testimonials",
    "بعد از فرم لاگین یه چت روم اضافه کن",
    "این صفحه سفیده، درستش کن",
  ])("yes: %s", (request) => {
    expect(isIterativeProjectTurn(withProject(request))).toBe(true);
  });

  it.each([
    "build a brand new website for my bakery",
    "start over from scratch",
    "now make a different game",
    "از صفر یه سایت جدید بساز",
    "یه بازی دیگه بساز",
  ])("no, that is a new project: %s", (request) => {
    expect(isIterativeProjectTurn(withProject(request))).toBe(false);
  });

  it("no, a question about the project keeps its normal routing", () => {
    expect(isIterativeProjectTurn(withProject("what is a flexbox?"))).toBe(false);
    expect(isIterativeProjectTurn(withProject("سلام"))).toBe(false);
  });

  it("no, the first build of a conversation (there is no project yet)", () => {
    expect(isIterativeProjectTurn([{ role: "user", content: "Design a login form" }])).toBe(false);
    expect(isIterativeProjectTurn([{ role: "user", content: "hi" }, { role: "assistant", content: "hello!" }, { role: "user", content: "add a chat room" }])).toBe(false);
  });

  it("works on what the browser really sends: the project snapshot pinned in front of the request", () => {
    const pinned = `=== CURRENT ACTIVE CODE STATE === [CURRENT CODE STATE]\nFile(s): index.html\n\`\`\`html index.html\n<p>x</p>\n\`\`\`\n\n---\n\nthis is a white page, please fix it`;
    const messages = [
      { role: "system", content: "[OPENHARNEX_CORE_V1] ... [CURRENT CODE STATE] ..." },
      { role: "user", content: "Design a login form" },
      { role: "assistant", content: "```html index.html\n…[code omitted here — the current version of the project is in the snapshot message below]\n```" },
      { role: "user", content: pinned },
    ];
    expect(latestUserRequest(messages)).toBe("this is a white page, please fix it");
    expect(isIterativeProjectTurn(messages)).toBe(true);
  });

  it("a continuation note appended to the request is not mistaken for the request", () => {
    const request = "after the login form add a chat room\n\n[Your previous reply to the request above was cut off before it was finished. This is how it ended:]\n---\ncode\n---\nContinue from exactly where it stopped.";
    expect(latestUserRequest([{ role: "user", content: request }])).toBe("after the login form add a chat room");
  });

  it("the core prompt that merely mentions [CURRENT CODE STATE] does not make a fresh chat look like it has a project", () => {
    expect(conversationHasProject([{ role: "system", content: "[CURRENT CODE STATE] is the project" }, { role: "user", content: "build a page" }])).toBe(false);
  });
});

describe("inferProjectCategory", () => {
  it("keeps a game a game, and everything else a website", () => {
    const game = [{ role: "assistant", content: "```html index.html\n<canvas id=c></canvas><script>requestAnimationFrame(loop)</script>\n```" }];
    expect(inferProjectCategory(game)).toBe("game");
    expect(inferProjectCategory([{ role: "assistant", content: reply("index.html") }])).toBe("website");
    expect(inferProjectCategory([], "game")).toBe("game");
  });
});

describe("what the server does with it", () => {
  const classifier = (): ClassifierCaller => vi.fn(async () => JSON.stringify({ category: "website", confidence: 0.97 })) as unknown as ClassifierCaller;

  it("a follow-up edit gets no design skills and does not even run the classifier", async () => {
    const callClassifier = classifier();
    const resolved = await resolveSkillExecution({ messages: withProject("this is a white page, please fix it"), reader: nodeReader, callClassifier });
    expect(callClassifier).not.toHaveBeenCalled();
    expect(resolved.selection.selected).toEqual([]);
    expect(resolved.modeASystemPrompt).toBe("");
    expect(resolved.needsPreview).toBe(true);
    expect(resolved.classification.category).toBe("website");
  });

  it("the first build still gets the design skills, exactly as before", async () => {
    const callClassifier = classifier();
    const resolved = await resolveSkillExecution({
      messages: [{ role: "user", content: "Build a high-craft SaaS landing page with smooth React animations" }],
      reader: nodeReader,
      callClassifier,
    });
    expect(callClassifier).toHaveBeenCalled();
    expect(resolved.selection.selected.length).toBeGreaterThan(0);
    expect(resolved.modeASystemPrompt.length).toBeGreaterThan(5_000);
  });

  it("a new project started in a conversation that already has one gets the skills again", async () => {
    const resolved = await resolveSkillExecution({
      messages: withProject("now build a brand new landing page for a coffee shop from scratch"),
      reader: nodeReader,
      callClassifier: classifier(),
    });
    expect(resolved.selection.selected.length).toBeGreaterThan(0);
  });

  it("the system prompt of an edit is the lean core rules only: a fraction of a first build's", async () => {
    const edit = await resolveSkillExecution({ messages: withProject("make the send button green"), reader: nodeReader, callClassifier: classifier() });
    const first = await resolveSkillExecution({
      messages: [{ role: "user", content: "Build a high-craft SaaS landing page with smooth React animations" }],
      reader: nodeReader,
      callClassifier: classifier(),
    });
    const system = (r: typeof edit) => (injectSkillSystemPrompt([{ role: "user", content: "x" }], r.modeASystemPrompt, { intent: "build" })[0]!.content as string).length;
    expect(system(edit)).toBeLessThan(8_000);
    expect(system(first)).toBeGreaterThan(system(edit) * 3);
  });

  it("an element edit from the preview keeps its own surgical prompt", async () => {
    const resolved = await resolveSkillExecution({
      messages: [{ role: "user", content: "[OPENBENI_ELEMENT_EDIT] (button) make it red" }],
      reader: nodeReader,
      callClassifier: classifier(),
    });
    expect(resolved.modeASystemPrompt).toContain("SURGICAL");
  });
});
