/**
 * Phase E — per-skill token ceiling.
 *
 * The request budget (14k tokens) is a shared pot. Without a per-document cap a
 * single oversized skill (taste-skill is ~30 KB) can eat most of it and push the
 * other core skills out of the prompt, which is exactly the "the model ignored
 * half the instructions" symptom. These tests drive the real selector with a
 * deterministic in-memory reader and assert both halves of the contract:
 *
 *   - no single skill ever exceeds the cap (default 4000, or the env override);
 *   - the skill that would otherwise be dropped still gets room.
 */
import { describe, expect, it } from "vitest";
import {
  resolveMaxTokensPerSkill,
  selectSkillsForCategory,
  DEFAULT_MAX_TOKENS_PER_SKILL,
  type SkillRegistry,
} from "../functions/api/_lib/skills";

const BULLET = "Bullet: keep spacing rhythm, contrast and hierarchy consistent in the layout.\n";

/** ~`tokens` tokens of skill-shaped markdown (4 chars per token). */
function skillBody(tokens: number): string {
  const chunk = BULLET.repeat(Math.ceil((tokens * 4) / BULLET.length));
  return `# Rules\n\n${chunk}`;
}

function makeRegistry(docs: Record<string, { tokens: number; core: boolean; priority: number }>): {
  registry: SkillRegistry;
  reader: { readRelative: (relativePath: string) => Promise<string | null> };
} {
  const files = new Map<string, string>();
  const skills: Record<string, unknown> = {};
  for (const [id, spec] of Object.entries(docs)) {
    files.set(`skills/${id}/SKILL.md`, skillBody(spec.tokens));
    skills[id] = {
      category: "website",
      priority: spec.priority,
      core: spec.core,
      tags: ["landing", "design"],
    };
  }
  const metas = Object.keys(docs).map((id) => ({
    id,
    name: id,
    description: "design rules",
    category: "website" as const,
    priority: docs[id]!.priority,
    core: docs[id]!.core,
    engine: "web" as const,
    tags: ["landing", "design"],
    estimatedTokens: docs[id]!.tokens,
    skillPath: `${id}/SKILL.md`,
  }));
  const registry = {
    config: {
      version: 1,
      defaults: {
        mode: "direct",
        maxTokensPerRequest: 14_000,
        maxSelectedSkills: { website: 3, game: 3, chat: 1, deep_thinking: 1, other: 1 },
        classifier: { model: "gpt-4o-mini", timeoutMs: 4500, historyMessages: 6, fallbackCategory: "chat", minConfidence: 0.45 },
      },
      providerModes: { openai: "direct" },
      modelModes: {},
      categoryPriorityNotes: {},
      skills,
    },
    skills: metas,
    byId: new Map(metas.map((meta) => [meta.id, meta])),
    designMdIndex: [],
  } as unknown as SkillRegistry;

  const reader = {
    readRelative: async (relativePath: string) => files.get(`skills/${relativePath}`) ?? null,
  };
  return { registry, reader };
}

const WEBSITE_PROMPT = [
  { role: "user" as const, content: "Design a modern landing page for my SaaS product" },
];

describe("resolveMaxTokensPerSkill", () => {
  it("defaults to 4000 tokens", () => {
    expect(resolveMaxTokensPerSkill()).toBe(DEFAULT_MAX_TOKENS_PER_SKILL);
    expect(DEFAULT_MAX_TOKENS_PER_SKILL).toBe(4000);
  });

  it("honours SKILL_MAX_TOKENS_PER_SKILL and never exceeds the request budget", () => {
    expect(resolveMaxTokensPerSkill({ SKILL_MAX_TOKENS_PER_SKILL: "2500" }, 14_000)).toBe(2500);
    expect(resolveMaxTokensPerSkill({ SKILL_MAX_TOKENS_PER_SKILL: "9000" }, 3_000)).toBe(3_000);
    // Nonsense values fall back to the default instead of disabling the cap.
    expect(resolveMaxTokensPerSkill({ SKILL_MAX_TOKENS_PER_SKILL: "abc" }, 14_000)).toBe(4000);
    expect(resolveMaxTokensPerSkill({ SKILL_MAX_TOKENS_PER_SKILL: "10" }, 14_000)).toBe(4000);
  });
});

describe("selectSkillsForCategory with a giant core skill", () => {
  it("clips the oversized skill instead of letting it eat the whole budget", async () => {
    const { registry, reader } = makeRegistry({
      // ~9000 tokens: over half the 14k budget if left alone.
      "taste-skill": { tokens: 9000, core: true, priority: 1 },
      impeccable: { tokens: 2000, core: true, priority: 2 },
    });

    const result = await selectSkillsForCategory({
      category: "website",
      messages: WEBSITE_PROMPT,
      registry,
      reader,
    });

    const taste = result.selected.find((skill) => skill.id === "taste-skill");
    const impeccable = result.selected.find((skill) => skill.id === "impeccable");
    expect(taste).toBeDefined();
    expect(impeccable).toBeDefined();
    expect(taste!.tokens).toBeLessThanOrEqual(DEFAULT_MAX_TOKENS_PER_SKILL);
    expect(taste!.truncated).toBe(true);
    // The whole point: the second core skill survives the clip.
    expect(impeccable!.truncated).toBe(false);
    expect(result.totalTokens).toBeLessThanOrEqual(14_000);
  });

  it("keeps small skills intact", async () => {
    const { registry, reader } = makeRegistry({
      "taste-skill": { tokens: 800, core: true, priority: 1 },
      impeccable: { tokens: 600, core: true, priority: 2 },
    });
    const result = await selectSkillsForCategory({
      category: "website",
      messages: WEBSITE_PROMPT,
      registry,
      reader,
    });
    expect(result.selected.every((skill) => skill.truncated === false)).toBe(true);
  });

  it("respects a lowered env cap", async () => {
    const { registry, reader } = makeRegistry({
      "taste-skill": { tokens: 3000, core: true, priority: 1 },
    });
    const result = await selectSkillsForCategory({
      category: "website",
      messages: WEBSITE_PROMPT,
      registry,
      reader,
      env: { SKILL_MAX_TOKENS_PER_SKILL: "1200" },
    });
    expect(result.selected[0]?.tokens).toBeLessThanOrEqual(1200);
  });
});
