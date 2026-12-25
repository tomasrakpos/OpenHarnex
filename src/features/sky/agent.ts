// SkyHarnex agent loop: observe → plan → safety gate → act → repeat.
// - Only schema-validated JSON actions execute (see types.ts).
// - Guide/dry-run never inject input; the helper is not even called.
// - Every step is audited locally (no keys, no screenshot bytes in the log).
// - Stop is immediate: AbortController + kill switch abort the step and
//   cancel anything queued in the helper.
import { uid } from "@/lib/id";
import { skyDesktop } from "./desktopBridge";
import { addSkyAudit, putSkyStep, putSkyTask } from "./db";
import { decideRisk, groundElement, plannerStep, resolveSkyModels } from "./providerBridge";
import { ChangeGate, KillSwitch, frameThumbnail, gateAction } from "./safety";
import type { SkyAction, SkyFrame, SkySettings, SkyStatus } from "./types";
import { describeAction } from "./types";
import type { AIModel, Provider } from "@/lib/types";

export interface SkyAgentEvents {
  onStatus: (status: SkyStatus, detail?: string) => void;
  onSay?: (text: string) => void;
  /** Ask the user to approve a gated action. Resolves true = proceed. */
  confirm?: (action: SkyAction, reason: string) => Promise<boolean>;
  onStep?: (description: string) => void;
}

export interface SkyRunInput {
  instruction: string;
  settings: SkySettings;
  providers: Provider[];
  models: AIModel[];
  getKey: (providerId: string) => Promise<string | null>;
  proxyUrl?: string;
  events: SkyAgentEvents;
}

export interface SkyRunResult {
  taskId: string;
  status: SkyStatus;
  summary?: string;
  error?: string;
  steps: number;
  tokensIn: number;
  tokensOut: number;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("aborted"));
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new Error("aborted"));
    }, { once: true });
  });
}

/**
 * Retry wrapper (sky.8, Freefall-style resilience): transient network/helper
 * failures get 2 retries with abort-aware backoff instead of killing the
 * task. Aborts always propagate immediately — Stop must stay instant.
 */
async function withRetry<T>(
  fn: () => Promise<T>,
  signal: AbortSignal,
  opts: { retries?: number; baseDelayMs?: number; label?: string } = {},
): Promise<T> {
  const retries = opts.retries ?? 2;
  const base = opts.baseDelayMs ?? 900;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal.aborted) throw new Error("aborted");
    try {
      return await fn();
    } catch (err) {
      if (signal.aborted || (err instanceof Error && err.message === "aborted")) throw err;
      lastErr = err;
      if (attempt === retries) break;
      const delay = base * Math.pow(2, attempt) + Math.random() * 250;
      await sleep(delay, signal).catch(() => undefined);
    }
  }
  throw lastErr;
}

export class SkyAgent {
  private controller: AbortController | null = null;
  readonly killSwitch = new KillSwitch();
  private steerQueue: string[] = [];

  get running(): boolean {
    return this.controller !== null;
  }

  /** Immediate stop: abort the in-flight model call and drop queued input. */
  stop(reason = "stopped by user"): void {
    this.killSwitch.trigger(reason);
    this.steerQueue = [];
    this.controller?.abort();
    // Best effort: latch the native helper's stop flag so nothing already
    // queued (keys, drags, scrolls) gets injected after the user hit stop.
    void skyDesktop()?.requestKillSwitch?.().catch(() => undefined);
  }

  /** Feed the agent a new instruction mid-run (steering). */
  steer(text: string): void {
    if (text.trim()) this.steerQueue.push(text.trim());
  }

  /** Feed an Esc key-down from the overlay/global hook. True = kill switch fired. */
  onEscape(): boolean {
    const fired = this.killSwitch.onEscape(Date.now());
    if (fired) this.stop("Esc pressed twice");
    return fired;
  }

  async run(input: SkyRunInput): Promise<SkyRunResult> {
    const { instruction, settings, providers, models, getKey, proxyUrl, events } = input;
    const taskId = uid("sky");
    const kill = this.killSwitch;
    kill.reset();
    const controller = new AbortController();
    this.controller = controller;
    const signal = controller.signal;

    const resolved = resolveSkyModels(providers, models, settings);
    const finish = async (
      status: SkyStatus,
      extra: Partial<SkyRunResult> = {},
    ): Promise<SkyRunResult> => {
      const result: SkyRunResult = {
        taskId,
        status,
        steps: extra.steps ?? 0,
        tokensIn: extra.tokensIn ?? 0,
        tokensOut: extra.tokensOut ?? 0,
        summary: extra.summary,
        error: extra.error,
      };
      events.onStatus(status, extra.error ?? extra.summary);
      await putSkyTask({
        id: taskId,
        title: instruction.slice(0, 80),
        instruction,
        mode: settings.mode,
        providerId: resolved.planner?.provider.id ?? settings.providerId,
        modelId: resolved.planner?.modelId ?? settings.modelId,
        status,
        steps: result.steps,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
        summary: result.summary,
        error: result.error,
        createdAt: startedAt,
        updatedAt: Date.now(),
      }).catch(() => undefined);
      this.controller = null;
      return result;
    };

    const startedAt = Date.now();
    const deadline = startedAt + Math.max(1, settings.maxSteps) * settings.stepTimeoutMs * 4;

    if (resolved.error === "noVisionModel" || !resolved.planner) {
      return finish("error", { error: "noVisionModel" });
    }
    const planner = resolved.planner;
    const grounding = resolved.grounding ?? (planner.vision ? planner : undefined);
    const desktop = skyDesktop();
    const isGuideLike = settings.mode === "guide" || settings.mode === "dry-run";

    if (!desktop && !isGuideLike) {
      return finish("error", { error: "desktopOnly" });
    }

    const gate = new ChangeGate();
    const history: string[] = [`Task: ${instruction}`];
    let tokensIn = 0;
    let tokensOut = 0;
    let frame: SkyFrame | null = null;
    let stepIndex = 0;
    // Resilience (sky.8): a transient planner failure records an error step
    // and the loop continues; only repeated consecutive failures stop the
    // task. This is what keeps long runs alive through blips.
    let consecutiveFailures = 0;

    const audit = async (tool: string, target: string, result: string) => {
      await addSkyAudit({ id: uid("skya"), taskId, at: Date.now(), tool, target, result }).catch(() => undefined);
    };
    const recordStep = async (
      action: SkyAction,
      result: SkyStepResult,
      detail?: string,
    ) => {
      const step = {
        id: uid("skys"),
        taskId,
        index: stepIndex,
        action,
        description: describeAction(action),
        result,
        detail,
        at: Date.now(),
      };
      await putSkyStep(step).catch(() => undefined);
      await audit(action.kind, describeAction(action), result + (detail ? `: ${detail}` : ""));
      events.onStep?.(`${describeAction(action)} → ${result}`);
      return step;
    };

    events.onStatus("thinking");
    try {
      while (stepIndex < settings.maxSteps) {
        if (signal.aborted || kill.stopped || Date.now() > deadline) break;
        while (this.steerQueue.length) {
          const msg = this.steerQueue.shift()!;
          history.push(`User steer: ${msg}`);
          events.onSay?.(msg);
        }

        // 1. Observe (change-gated: plan only when the screen changed or the
        //    heartbeat interval elapsed. While the screen is static the model
        //    would receive the identical frame it just saw — skip that call
        //    and its image tokens entirely.)
        if (desktop) {
          events.onStatus("thinking");
          const next = await withRetry(
            () =>
              desktop.capture(
                settings.privateApp ? { title: settings.privateApp, privateApp: settings.privateApp } : undefined,
              ),
            signal,
            { label: "capture" },
          ).catch(() => null);
          if (next) {
            const thumb = await frameThumbnail(next);
            if (thumb) {
              const { keep } = gate.check(thumb, Date.now());
              if (!keep) {
                await sleep(300, signal).catch(() => undefined);
                continue;
              }
            }
            // No thumbnail pipeline (unit tests / non-DOM runtimes): always
            // plan against the newest frame, exactly as before.
            frame = next;
          }
        }

        // 2. Plan one validated action. Streaming narration: the model's
        //    partial output reaches the overlay as it arrives (throttled),
        //    so the user sees/hears progress while the planner works —
        //    the stream must not fall silent just because a chunk is late.
        events.onStatus("thinking");
        let narrateTimer: number | null = null;
        let narratePending = "";
        let planned: Awaited<ReturnType<typeof plannerStep>>;
        try {
          planned = await withRetry(
          () =>
            plannerStep({
              resolved: planner,
              getKey,
              instruction,
              history,
              frame,
              settings,
              proxyUrl,
              signal,
              onNarrate: (partial) => {
                // Environment-safe scheduling: tests run in node (no
                // `window`), the app in the browser. Narration must never
                // break planning either way.
                narratePending = partial;
                if (narrateTimer === null) {
                  narrateTimer = setTimeout(() => {
                    narrateTimer = null;
                    const visible = narratePending.replace(/\s+/g, " ").trim().slice(-180);
                    if (visible) events.onSay?.(visible);
                  }, 600) as unknown as number;
                }
              },
            }),
          signal,
          { label: "plan" },
        ).finally(() => {
          if (narrateTimer !== null) {
            clearTimeout(narrateTimer);
            narrateTimer = null;
          }
        });
        } catch (err) {
          if (signal.aborted || (err instanceof Error && err.message === "aborted")) throw err;
          // Transient planner failure after all retries: record, back off a
          // beat and keep the task alive — one blip must not end the run.
          consecutiveFailures += 1;
          await recordStep({ kind: "observe" }, "error", err instanceof Error ? err.message : "plan failed");
          if (consecutiveFailures >= 3) {
            return finish("error", {
              error: err instanceof Error ? err.message : "plan failed",
              steps: stepIndex,
              tokensIn,
              tokensOut,
            });
          }
          await sleep(1500 * consecutiveFailures, signal).catch(() => undefined);
          stepIndex += 1;
          continue;
        }
        consecutiveFailures = 0;
        tokensIn += planned.tokensIn;
        tokensOut += planned.tokensOut;
        if (tokensIn + tokensOut > Math.max(1, settings.maxTokensBudget)) {
          await recordStep({ kind: "observe" }, "error", "token budget exceeded");
          return finish("error", { error: "tokenBudget", steps: stepIndex, tokensIn, tokensOut });
        }

        const action = planned.action;
        if (!action) {
          await recordStep({ kind: "observe" }, "error", "invalid model output");
          history.push("Model returned invalid output; emit one JSON action only.");
          stepIndex += 1;
          continue;
        }

        // Grounding fallback: a coordinate-free click intent from a
        // text-only planner is located by the vision model when possible.
        let effective: SkyAction = action;
        if (
          (action.kind === "click") &&
          grounding &&
          !planner.vision &&
          typeof (action as { description?: string }).description === "string"
        ) {
          const desc = (action as unknown as { description: string }).description;
          if (frame) {
            const point = await groundElement(grounding, getKey, desc, frame, proxyUrl, signal).catch(() => null);
            if (point) effective = { kind: "click", x: point.x, y: point.y };
          }
        }

        // 3. Terminal actions first (no injection, no gate)
        if (effective.kind === "done") {
          await recordStep(effective, "ok");
          return finish("done", { summary: effective.summary, steps: stepIndex + 1, tokensIn, tokensOut });
        }
        if (effective.kind === "say") {
          await recordStep(effective, "ok");
          events.onSay?.(effective.text);
          history.push(`Said: ${effective.text}`);
          stepIndex += 1;
          continue;
        }
        if (effective.kind === "ask_user") {
          await recordStep(effective, "ok");
          events.onStatus("paused", effective.question);
          events.onSay?.(effective.question);
          // Wait for a steer message or stop.
          const waitDeadline = Date.now() + 5 * 60_000;
          while (!this.steerQueue.length && !signal.aborted && Date.now() < waitDeadline) {
            await sleep(500, signal).catch(() => undefined);
            if (signal.aborted) break;
          }
          stepIndex += 1;
          continue;
        }
        if (effective.kind === "observe" || effective.kind === "wait") {
          await recordStep(effective, "ok");
          if (effective.kind === "wait") await sleep(Math.min(effective.ms, 2000), signal).catch(() => undefined);
          history.push(`Step ${stepIndex + 1}: ${describeAction(effective)}`);
          stepIndex += 1;
          continue;
        }

        // 4. Safety gate (guide/dry-run deny all mutating kinds here)
        const gateResult = gateAction(effective, {
          mode: settings.mode,
          frontApp: frame?.title,
          confirmations: settings.confirmations,
          shellAllowed: settings.shellAllowed,
          allowlist: settings.allowlist,
          blocklist: settings.blocklist,
        });

        if (gateResult.verdict === "deny") {
          if (isGuideLike) {
            // Guide/dry-run: show what would happen, inject nothing.
            await recordStep(effective, "would", gateResult.reason);
            history.push(`Step ${stepIndex + 1}: would ${describeAction(effective)}`);
          } else {
            await recordStep(effective, "denied", gateResult.reason);
            history.push(`Step ${stepIndex + 1}: ${describeAction(effective)} DENIED (${gateResult.reason})`);
          }
          stepIndex += 1;
          continue;
        }

        if (gateResult.verdict === "confirm") {
          // Optional decider can only raise the floor, never lower it.
          let risk = 0;
          if (resolved.decider) {
            risk = await decideRisk(resolved.decider, getKey, effective, proxyUrl, signal).catch(() => 0);
          }
          events.onStatus("confirming", `${describeAction(effective)} (${gateResult.reason}${risk > 0 ? `, risk ${risk.toFixed(2)}` : ""})`);
          const approved = events.confirm
            ? await events.confirm(effective, gateResult.reason)
            : false; // never auto-approve without a UI to ask in
          if (!approved) {
            await recordStep(effective, "denied", "not approved");
            history.push(`Step ${stepIndex + 1}: ${describeAction(effective)} NOT APPROVED`);
            stepIndex += 1;
            continue;
          }
        }

        // 5. Execute (or would-run in dry-run handled by the gate already)
        events.onStatus("acting");
        if (isGuideLike) {
          await recordStep(effective, "would", gateResult.reason);
          history.push(`Step ${stepIndex + 1}: would ${describeAction(effective)}`);
        } else if (desktop) {
          const res = await desktop.execute(effective).catch((err: unknown) => ({
            ok: false,
            detail: err instanceof Error ? err.message : "execute failed",
          }));
          await recordStep(effective, res.ok ? "ok" : "error", res.detail);
          history.push(`Step ${stepIndex + 1}: ${describeAction(effective)} → ${res.ok ? "ok" : `error: ${res.detail ?? ""}`}`);
          if (!res.ok) await sleep(600, signal).catch(() => undefined);
        } else {
          await recordStep(effective, "error", "desktopOnly");
          return finish("error", { error: "desktopOnly", steps: stepIndex, tokensIn, tokensOut });
        }
        stepIndex += 1;
      }
    } catch (err) {
      if (signal.aborted || kill.stopped) {
        return finish("stopped", { steps: stepIndex, tokensIn, tokensOut });
      }
      return finish("error", {
        error: err instanceof Error ? err.message : "agentError",
        steps: stepIndex,
        tokensIn,
        tokensOut,
      });
    }

    if (kill.stopped || signal.aborted) {
      return finish("stopped", { steps: stepIndex, tokensIn, tokensOut });
    }
    return finish("paused", { steps: stepIndex, tokensIn, tokensOut });
  }
}

type SkyStepResult = "ok" | "denied" | "skipped" | "error" | "would";
