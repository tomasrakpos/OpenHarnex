import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_AUTO_RESUMES, ResumeCoordinator, isResumableFailure, resumeDelayMs, type ResumeEnvironment } from "../src/lib/autoResume";

describe("isResumableFailure", () => {
  it("a dropped connection is worth picking up again, with or without text already received", () => {
    expect(isResumableFailure("network", false)).toBe(true);
    expect(isResumableFailure("network", true)).toBe(true);
  });
  it("a stream that went quiet after it had started is too, but not one that never produced anything (a model that is still thinking would just be made to think, and be billed, again)", () => {
    expect(isResumableFailure("timeout", true)).toBe(true);
    expect(isResumableFailure("timeout", false)).toBe(false);
  });
  it("a provider that dropped the stream in the middle of an answer is too, but not one that refused at the start", () => {
    expect(isResumableFailure("server", true)).toBe(true);
    expect(isResumableFailure("server", false)).toBe(false);
  });
  it("a refused request would fail the same way again", () => {
    for (const kind of ["auth", "rate-limit", "http", "cors", "unknown", undefined]) expect(isResumableFailure(kind, true), String(kind)).toBe(false);
  });
});

describe("resumeDelayMs", () => {
  it("grows with each try and then stays put", () => {
    expect(resumeDelayMs(0)).toBeLessThan(resumeDelayMs(1));
    expect(resumeDelayMs(1)).toBeLessThan(resumeDelayMs(2));
    expect(resumeDelayMs(9)).toBe(resumeDelayMs(2));
  });
});

describe("ResumeCoordinator", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(overrides: Partial<ResumeEnvironment> = {}) {
    const state = { visible: true, online: true, idle: true, relevant: true };
    const resume = vi.fn(async () => undefined);
    const env: ResumeEnvironment = {
      isVisible: () => state.visible,
      isOnline: () => state.online,
      isIdle: () => state.idle,
      stillRelevant: () => state.relevant,
      resume,
      setTimer: (cb, ms) => setTimeout(cb, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      ...overrides,
    };
    return { coordinator: new ResumeCoordinator(env), state, resume };
  }

  it("carries the reply on by itself once the user is looking at the page and online", async () => {
    const { coordinator, resume } = setup();
    coordinator.note("c1", "m1");
    expect(resume).not.toHaveBeenCalled(); // not instantly: the page settles first
    await vi.advanceTimersByTimeAsync(1_300);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledWith("m1");
  });

  it("waits while the app is in the background, and goes as soon as the user is back", async () => {
    const { coordinator, state, resume } = setup();
    state.visible = false;
    coordinator.note("c1", "m1");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(resume).not.toHaveBeenCalled();
    state.visible = true;
    coordinator.nudge();
    await vi.advanceTimersByTimeAsync(900);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("waits for the network too", async () => {
    const { coordinator, state, resume } = setup();
    state.online = false;
    coordinator.note("c1", "m1");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(resume).not.toHaveBeenCalled();
    state.online = true;
    coordinator.nudge();
    await vi.advanceTimersByTimeAsync(900);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("does not interfere when the user has already started something else", async () => {
    const { coordinator, state, resume } = setup();
    state.idle = false;
    coordinator.note("c1", "m1");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(resume).not.toHaveBeenCalled();
    expect(coordinator.hasPending()).toBe(false);
  });

  it("does not continue a reply the user has left behind (another chat, deleted message)", async () => {
    const { coordinator, state, resume } = setup();
    state.relevant = false;
    coordinator.note("c1", "m1");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(resume).not.toHaveBeenCalled();
  });

  it("gives up after a few tries so an outage ends with the Continue button, not a loop", async () => {
    const { coordinator, resume } = setup();
    for (let i = 0; i < MAX_AUTO_RESUMES + 3; i += 1) {
      coordinator.note("c1", "m1"); // each attempt failed again with a connection problem
      await vi.advanceTimersByTimeAsync(20_000);
    }
    expect(resume).toHaveBeenCalledTimes(MAX_AUTO_RESUMES);
  });

  it("each reply has its own allowance", async () => {
    const { coordinator, resume } = setup();
    for (let i = 0; i < MAX_AUTO_RESUMES; i += 1) {
      coordinator.note("c1", "m1");
      await vi.advanceTimersByTimeAsync(20_000);
    }
    coordinator.note("c1", "m2");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(resume).toHaveBeenCalledTimes(MAX_AUTO_RESUMES + 1);
  });

  it("forget() cancels the wait (the user pressed Continue themselves)", async () => {
    const { coordinator, resume } = setup();
    coordinator.note("c1", "m1");
    coordinator.forget("m1");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(resume).not.toHaveBeenCalled();
  });

  it("forget() of another message leaves the wait alone", async () => {
    const { coordinator, resume } = setup();
    coordinator.note("c1", "m1");
    coordinator.forget("other");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("a nudge with nothing waiting does nothing", async () => {
    const { coordinator, resume } = setup();
    coordinator.nudge();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(resume).not.toHaveBeenCalled();
  });

  it("a failing resume does not break the coordinator", async () => {
    const { coordinator } = setup({ resume: vi.fn(async () => Promise.reject(new Error("boom"))) });
    coordinator.note("c1", "m1");
    await expect(vi.advanceTimersByTimeAsync(2_000)).resolves.not.toThrow();
  });
});
