// SkyHarnex floating bar — top-center of the desktop, out of the way.
//
// The closed state is a small pill built exactly like the credits bar
// (CreditJellyGauge): Apple Tahoe LiquidGlass + jelly stretch, with the same
// green WaterRippleFill track inside. Clicking it plays Harnex Studio's dock
// motion (features/studio/shell/dockMotion — the motion behind the AI chip at
// the bottom of Studio): one number `u` morphs the pill downward into the open
// bar, and closing (the ✕, or Stop) is that same motion run backwards. The open
// bar is the same LiquidGlass material; inside it sit the voice level strip —
// the credits' green water, rising and falling with the microphone — a text
// task field, and the chat composer's orange GlassButtons (mic mute/unmute,
// send, stop). Pressing Stop stops the agent and closes the bar with the same
// animation.
//
// The shape is a window with `overflow: hidden` that clips the bar, which is
// laid out at its final size inside it — nothing is stretched or distorted.
// No clip-path/opacity/filter is put on the shape itself: the surface is
// liquid glass (backdrop-filter), and any such ancestor becomes its "backdrop
// root" and flattens the glass until the animation ends (same rule as the
// Studio dock).
//
// Rendered in its own frameless, always-on-top Electron window (hash route
// `#sky-overlay`) so it never steals focus from the target app and can be
// excluded from captures; the same component powers the in-app preview.
import * as React from "react";
import {
  animate,
  motion,
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
  useTransform,
} from "framer-motion";
import { Mic, MicOff, OctagonX, Send, Settings2, X } from "lucide-react";
import { GlassButton } from "@/components/ui/glass-button";
import { LiquidGlass } from "@/components/ui/apple-tahoe-liquid-glass-button";
import { WaterRippleFill } from "@/components/ui/water-ripple-image";
import {
  bloomLayer,
  chipLayer,
  dockFrame,
  DOCK_CLOSE_EASE,
  DOCK_CLOSE_SECONDS,
  DOCK_OPEN_SECONDS,
  type DockGeo,
} from "@/features/studio/shell/dockMotion";
import { attachJellyStretch } from "@/lib/useJellyStretch";
import { describeAction, type SkyAction } from "./types";
import { useSkyStore } from "./store";
import { SttError, startWebStt, sttDestination } from "./stt";
import { skyDesktop } from "./desktopBridge";
import { useProvidersStore } from "@/stores/providers";
import { useSettingsStore } from "@/stores/settings";
import { useUiStore } from "@/stores/ui";
import { useT } from "@/lib/i18n";

/** Map an agent error code to a translated, user-facing message. */
function useErrorText(code: string): string {
  const t = useT();
  switch (code) {
    case "noVisionModel":
      return t("sky.noVisionModel");
    case "desktopOnly":
      return t("sky.desktopOnlyError");
    case "tokenBudget":
      return t("sky.tokenBudgetError");
    default:
      return code ? `${t("sky.taskFailed")} ${code}` : "";
  }
}

interface PendingConfirm {
  action: SkyAction;
  reason: string;
  resolve: (approved: boolean) => void;
}

// The credits bar's emerald-green water, at 100% (CreditJellyGauge's
// waterPalette(100) → creditHue 142° → h1 134°, h2 150°). Same helper math.
function hslToRgb01(hDeg: number, sPct: number, lPct: number): [number, number, number] {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const s = sPct / 100;
  const l = lPct / 100;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [channel(h + 1 / 3), channel(h), channel(h - 1 / 3)];
}

const GREEN_A = hslToRgb01(134, 80, 40);
const GREEN_B = hslToRgb01(150, 86, 54);
const GREEN_DEEP = hslToRgb01(134, 82, 26);

/** The credits' water track, reused as the voice level meter. The bubble's
 * width is driven straight from the level loop (no React re-renders). */
function VoiceTrack({
  className,
  active,
  registerRef,
}: {
  className?: string;
  active: boolean;
  registerRef: (el: HTMLSpanElement | null) => void;
}) {
  return (
    <span className={`sky-track${className ? ` ${className}` : ""}`} aria-hidden="true">
      <span ref={registerRef} className="sky-bubble" style={{ width: "7%" }}>
        <WaterRippleFill
          colorA={GREEN_A}
          colorB={GREEN_B}
          colorDeep={GREEN_DEEP}
          scale={5.2}
          illumination={0.28}
          surfaceDistortion={0.05}
          waterDistortion={0.03}
          speed={1}
          active={active}
        />
        <span className="sky-bubble-gloss" aria-hidden="true" />
      </span>
    </span>
  );
}

type Phase = "closed" | "opening" | "open" | "closing";

const INSTANT = { duration: 0 } as const;
const blur = (px: number) => (px < 0.05 ? "none" : `blur(${px.toFixed(2)}px)`);
const BOX_RADIUS = 26;

export function SkyOverlay({ standalone = true }: { standalone?: boolean }) {
  const t = useT();
  const settings = useSkyStore((s) => s.settings);
  const status = useSkyStore((s) => s.status);
  const statusDetail = useSkyStore((s) => s.statusDetail);
  const lastSay = useSkyStore((s) => s.lastSay);
  const agent = useSkyStore((s) => s.agent);
  const setStatus = useSkyStore((s) => s.setStatus);
  const setSay = useSkyStore((s) => s.setSay);
  const loadSky = useSkyStore((s) => s.load);
  const providers = useProvidersStore((s) => s.providers);
  const models = useProvidersStore((s) => s.models);
  const getKey = useProvidersStore((s) => s.getKey);
  const proxyUrl = useSettingsStore((s) => s.settings.proxyUrl);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const setView = useUiStore((s) => s.setView);

  const [text, setText] = React.useState("");
  const [listening, setListening] = React.useState(false);
  const [interim, setInterim] = React.useState("");
  const [errorText, setErrorText] = React.useState("");
  const [steps, setSteps] = React.useState(0);
  const [tokens, setTokens] = React.useState({ tin: 0, tout: 0 });
  const [pending, setPending] = React.useState<PendingConfirm | null>(null);
  const stopRef = React.useRef<(() => void) | null>(null);
  const translatedError = useErrorText(errorText);

  // ── open/close morph (Studio dock motion, top-anchored) ────────────────────
  const reduce = useReducedMotion();
  const [uiOpen, setUiOpen] = React.useState(standalone);
  const [phase, setPhase] = React.useState<Phase>(standalone ? "open" : "closed");
  const [focusTick, setFocusTick] = React.useState(0);
  const stageRef = React.useRef<HTMLDivElement>(null);
  const boxRef = React.useRef<HTMLDivElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const surfaceRef = React.useRef<HTMLDivElement>(null);
  const chipStageRef = React.useRef<HTMLDivElement>(null);
  const chipBtnRef = React.useRef<HTMLButtonElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const prevPhase = React.useRef<Phase>(phase);
  const phaseRef = React.useRef<Phase>(phase);
  phaseRef.current = phase;
  const geo = React.useRef<DockGeo>({
    chipW: 0,
    chipH: 0,
    chipBottom: 0,
    chipRadius: 14,
    boxW: 0,
    boxH: 0,
    boxRadius: BOX_RADIUS,
  });

  const u = useMotionValue(standalone ? 1 : 0);
  const chipOpacity = useTransform(u, (v) => chipLayer(v).opacity);
  const chipFilter = useTransform(u, (v) => blur(chipLayer(v).blur));
  const chipScale = useTransform(u, (v) => chipLayer(v).scale);
  const bloom = useTransform(u, bloomLayer);

  // The shape is written straight to the elements every frame (size, position,
  // per-corner radii, content placement): routing it through React props would
  // leave it a frame behind. Settled, the inline styles are removed again and
  // plain CSS lays the bar out (it grows when the say/error line appears).
  const paint = React.useCallback((v: number) => {
    const el = boxRef.current;
    const content = contentRef.current;
    if (!el || !content || phaseRef.current === "open") return;
    const g = geo.current;
    const f = dockFrame(v, g);
    const s = el.style;
    s.width = `${f.width.toFixed(2)}px`;
    s.height = `${f.height.toFixed(2)}px`;
    s.left = `${Math.max(0, (g.boxW - f.width) / 2).toFixed(2)}px`;
    s.top = `${Math.max(0, g.boxH - f.bottom - f.height).toFixed(2)}px`;
    s.borderRadius = f.radius.map((r) => `${r.toFixed(2)}px`).join(" ");
    content.style.width = `${g.boxW.toFixed(2)}px`;
    content.style.top = `${((f.height - g.boxH) / 2).toFixed(2)}px`;
    content.style.transform = `translateX(-50%) scale(${f.contentScale.toFixed(4)})`;
    content.style.opacity = f.contentOpacity.toFixed(3);
    content.style.filter = blur(f.contentBlur);
    if (surfaceRef.current) surfaceRef.current.style.opacity = f.fill.toFixed(3);
  }, []);
  useMotionValueEvent(u, "change", paint);

  /** Reads the chip and the bar. Called while the bar is laid out at its final
   * size (the chip is in the closed layout; the content is measured at the
   * width it will have when open). */
  const measure = React.useCallback(() => {
    const stage = stageRef.current;
    const content = contentRef.current;
    const chip = chipStageRef.current;
    if (!stage || !content || !chip) return;
    const width = stage.clientWidth;
    content.style.width = `${width}px`;
    const chipH = chip.offsetHeight;
    geo.current = {
      chipW: chip.offsetWidth,
      chipH,
      // The chip sits at the TOP of the stage, so — measured from the stage's
      // bottom edge (which is the bar's bottom edge when open) — it is
      // boxH − chipH up. dockFrame then grows the shape downward out of it.
      chipBottom: Math.max(0, content.offsetHeight - chipH),
      chipRadius: Math.max(1, chipH / 2),
      boxW: width,
      boxH: content.offsetHeight,
      boxRadius: BOX_RADIUS,
    };
  }, []);

  // Track the room the bar lives in (a resize mid-move just re-aims the shape).
  React.useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      geo.current = { ...geo.current, boxW: el.clientWidth };
      paint(u.get());
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [paint, u]);

  // uiOpen is the single source of truth; the phase follows it (and keeps the
  // bar mounted while it closes).
  React.useLayoutEffect(() => {
    setPhase((cur) =>
      uiOpen
        ? cur === "open" || cur === "opening"
          ? cur
          : "opening"
        : cur === "closed" || cur === "closing"
          ? cur
          : "closing",
    );
  }, [uiOpen]);

  // A move: read the geometry (only when starting from an end — a half-way turn
  // keeps the shape it has), then play `u` towards the target. Opening and
  // closing differ only in direction (and a little in speed) — the Studio
  // dock's rule, so closing really is opening reversed.
  React.useLayoutEffect(() => {
    if (phase !== "opening" && phase !== "closing") return;
    const from = u.get();
    if (from < 0.001 || from > 0.999 || geo.current.boxH === 0) measure();
    const stage = stageRef.current;
    if (stage) stage.style.height = `${geo.current.boxH.toFixed(2)}px`;
    paint(from);
    const opening = phase === "opening";
    const target = opening ? 1 : 0;
    const distance = Math.abs(target - from);
    const controls = animate(
      u,
      target,
      reduce || distance === 0
        ? INSTANT
        : opening
          ? { duration: DOCK_OPEN_SECONDS * distance, ease: "linear" }
          : { duration: DOCK_CLOSE_SECONDS * Math.max(0.4, distance), ease: [...DOCK_CLOSE_EASE] },
    );
    let cancelled = false;
    void controls.then(() => {
      if (!cancelled) setPhase(opening ? "open" : "closed");
    });
    return () => {
      cancelled = true;
      controls.stop();
    };
  }, [phase, u, reduce, measure, paint]);

  const mounted = phase !== "closed";
  const settled = phase === "open";

  // Settled open: plain CSS lays the bar out again (a layout effect, so there
  // is no frame in between), and the bar gets its jelly stretch (the credits
  // pill's material behaviour) for as long as it is at rest.
  React.useLayoutEffect(() => {
    if (phase !== "open") return;
    boxRef.current?.removeAttribute("style");
    contentRef.current?.removeAttribute("style");
    surfaceRef.current?.style.removeProperty("opacity");
    stageRef.current?.style.removeProperty("height");
  }, [phase]);

  React.useEffect(() => {
    if (phase !== "open") return;
    const el = boxRef.current;
    if (!el) return;
    return attachJellyStretch(el, el, { ignoreInteractiveChildren: true });
  }, [phase]);

  // The closed chip carries the same jelly stretch as the credits pill.
  React.useEffect(() => {
    const el = chipStageRef.current;
    if (!el) return;
    return attachJellyStretch(el, el, {});
  }, []);

  // Focus the task field when the user opens the bar from the chip.
  React.useEffect(() => {
    if (phase === "open" && focusTick > 0) inputRef.current?.focus({ preventScroll: true });
  }, [phase, focusTick]);

  // Once the chip is back, hand focus to it so keyboard users keep their place.
  React.useEffect(() => {
    if (prevPhase.current === "closing" && phase === "closed") {
      chipBtnRef.current?.focus({ preventScroll: true });
    }
    prevPhase.current = phase;
  }, [phase]);

  // In the in-app preview the bar mounts closed and blooms open on its own.
  React.useEffect(() => {
    if (standalone) return;
    const id = window.setTimeout(() => setUiOpen(true), 350);
    return () => window.clearTimeout(id);
  }, [standalone]);

  const openBar = React.useCallback(() => {
    setUiOpen(true);
    setFocusTick((n) => n + 1);
  }, []);
  const closeBar = React.useCallback(() => setUiOpen(false), []);

  // LiquidGlass appearance follows the app theme (the html `dark` class).
  const [appearance, setAppearance] = React.useState<"dark" | "light">(() =>
    typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light",
  );
  React.useEffect(() => {
    const root = document.documentElement;
    const sync = () => setAppearance(root.classList.contains("dark") ? "dark" : "light");
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, []);

  // ── voice level → the water strips ─────────────────────────────────────────
  const bubbleRefs = React.useRef<Array<HTMLSpanElement | null>>([]);
  const setBubble0 = React.useCallback((el: HTMLSpanElement | null) => {
    bubbleRefs.current[0] = el;
  }, []);
  const setBubble1 = React.useCallback((el: HTMLSpanElement | null) => {
    bubbleRefs.current[1] = el;
  }, []);

  // While the mic is live, the water level follows the real microphone
  // (AnalyserNode RMS). If no mic stream is available (preview sandbox,
  // denied permission) a smooth simulated level keeps the meter alive so the
  // surface can still be reviewed — it never pretends to transcribe.
  React.useEffect(() => {
    let raf = 0;
    let cancelled = false;
    let level = 0.07;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    const samples = new Uint8Array(512);

    const apply = (v: number) => {
      const pct = Math.max(4, Math.min(100, v * 100)).toFixed(1);
      for (const b of bubbleRefs.current) if (b) b.style.width = `${pct}%`;
    };

    const tick = () => {
      if (cancelled) return;
      const now = performance.now() / 1000;
      if (listening) {
        let target: number;
        if (analyser) {
          analyser.getByteTimeDomainData(samples);
          let sum = 0;
          for (let i = 0; i < samples.length; i++) {
            const d = (samples[i] - 128) / 128;
            sum += d * d;
          }
          target = Math.min(1, Math.sqrt(sum / samples.length) * 3.4 + 0.05);
        } else {
          target =
            0.42 + 0.26 * Math.sin(now * 2.3) * Math.sin(now * 0.9 + 1.7) + 0.12 * Math.sin(now * 7.1);
        }
        level += (Math.max(0.05, target) - level) * 0.3;
      } else {
        // At rest the water idles near the bottom, breathing gently.
        level += (0.07 + 0.015 * Math.sin(now * 1.4) - level) * 0.08;
      }
      apply(level);
      raf = requestAnimationFrame(tick);
    };

    if (listening && typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({ audio: true })
        .then((s) => {
          if (cancelled) {
            s.getTracks().forEach((tr) => tr.stop());
            return;
          }
          stream = s;
          const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (!AC) return;
          ctx = new AC();
          analyser = ctx.createAnalyser();
          analyser.fftSize = 1024;
          ctx.createMediaStreamSource(s).connect(analyser);
        })
        .catch(() => {
          analyser = null; // simulated fallback drives the meter
        });
    }

    raf = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((tr) => tr.stop());
      void ctx?.close().catch(() => undefined);
    };
  }, [listening]);

  // ── agent wiring (unchanged behaviour) ─────────────────────────────────────
  React.useEffect(() => {
    void loadSky();
  }, [loadSky]);

  // Global Esc kill switch (in-window) + native helper subscription. Stopping
  // also closes the bar back into its chip.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && agent?.onEscape()) {
        setStatus("stopped");
        setUiOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    const unsubscribe = skyDesktop()?.onKillSwitch(() => {
      agent?.stop("Esc pressed twice (system)");
      setStatus("stopped");
      setUiOpen(false);
    });
    return () => {
      window.removeEventListener("keydown", onKey);
      unsubscribe?.();
    };
  }, [agent, setStatus]);

  const modelLabel = React.useMemo(() => {
    const m = models.find((x) => x.providerId === settings.providerId && x.modelId === settings.modelId);
    if (m) return m.displayName || m.modelId;
    const vision = models.find((x) => x.enabled && x.capabilities.includes("vision"));
    if (vision) {
      const p = providers.find((x) => x.id === vision.providerId);
      return `${p?.name ?? ""} · ${vision.displayName || vision.modelId}`;
    }
    return settings.modelId || "—";
  }, [models, providers, settings.providerId, settings.modelId]);

  const stopAll = React.useCallback(() => {
    agent?.stop("stopped by user");
    stopRef.current?.();
    stopRef.current = null;
    setListening(false);
    setStatus("stopped");
    pending?.resolve(false);
    setPending(null);
    // Stop closes the bar — the reverse of the Studio dock's opening.
    setUiOpen(false);
  }, [agent, pending, setStatus]);

  const runTask = React.useCallback(
    async (instruction: string) => {
      if (!agent || !instruction.trim()) return;
      setErrorText("");
      setSteps(0);
      setTokens({ tin: 0, tout: 0 });
      setSay("");
      const s = useSkyStore.getState().settings;
      const result = await agent.run({
        instruction,
        settings: s,
        providers: useProvidersStore.getState().providers,
        models: useProvidersStore.getState().models,
        getKey,
        proxyUrl: proxyUrl || undefined,
        events: {
          onStatus: (next, detail) => setStatus(next, detail),
          onSay: (sayText) => setSay(sayText),
          onStep: (desc) => {
            void desc;
            setSteps((n) => n + 1);
          },
          confirm: (action, reason) =>
            new Promise<boolean>((resolve) => {
              setPending({ action, reason, resolve });
            }),
        },
      });
      setTokens({ tin: result.tokensIn, tout: result.tokensOut });
      if (result.error) {
        setErrorText(result.error);
      } else {
        // Task done: bloom back into the chip (errors stay open to be read).
        window.setTimeout(() => {
          if (useSkyStore.getState().status === "done") setUiOpen(false);
        }, 1500);
      }
    },
    [agent, getKey, proxyUrl, setSay, setStatus],
  );

  const toggleMic = React.useCallback(() => {
    if (listening) {
      stopRef.current?.();
      stopRef.current = null;
      setListening(false);
      if (status === "listening") setStatus("idle");
      return;
    }
    const s = useSkyStore.getState().settings;
    if (sttDestination(s) !== "browser-service") {
      // Local/cloud STT needs a recorded blob (MediaRecorder); the bar's
      // quick path uses Web Speech. Fog-of-war: tell the user, never fake it.
      setErrorText("sttFailed");
      setSay(t("sky.sttFailed"));
      return;
    }
    const { session, done } = startWebStt(s, (txt) => {
      setInterim(txt);
      setText(txt);
    });
    stopRef.current = session.stop;
    setListening(true);
    setStatus("listening");
    void done
      .then((transcript) => {
        setListening(false);
        setInterim("");
        if (transcript.trim()) void runTask(transcript.trim());
      })
      .catch((err: unknown) => {
        setListening(false);
        setInterim("");
        setSay(err instanceof SttError ? err.message : t("sky.sttFailed"));
        setStatus("error");
      });
  }, [listening, runTask, setSay, setStatus, status, t]);

  const statusLabel =
    status === "listening"
      ? t("sky.listening")
      : status === "thinking"
        ? t("sky.thinking")
        : status === "acting"
          ? t("sky.acting")
          : status === "confirming"
            ? t("sky.confirming")
            : status === "paused"
              ? t("sky.paused")
              : status === "stopped"
                ? t("sky.stopped")
                : status === "done"
                  ? t("sky.done")
                  : status === "error"
                    ? t("sky.error")
                    : t("sky.idle");

  const busy = status === "thinking" || status === "acting" || status === "confirming" || status === "listening";

  const openSettings = React.useCallback(() => {
    setView("chat");
    setSettingsOpen(true);
  }, [setSettingsOpen, setView]);

  const glassProps = {
    refraction: 22,
    bezel: 12,
    blur: 2,
    saturation: 1.4,
    brightness: 1.05,
    dispersion: 0,
    fallbackBlur: 10,
    mode: "auto",
    interactive: false,
    motion: "full",
    fluid: false,
  } as const;

  return (
    <>
      <div className="sky-root" data-sky-overlay role="toolbar" aria-label={t("sky.title")}>
        <div ref={stageRef} className="sky-stage" data-mounted={mounted || undefined}>
          {/* brand-coloured bloom that swells at mid-flight (Studio dock) */}
          <motion.div aria-hidden="true" className="sky-bloom" style={{ opacity: bloom }} />

          {/* the chip: the credits pill — LiquidGlass + jelly + green water.
              Clicking it blooms the bar out of it, Studio-dock style. */}
          <motion.div
            className="sky-chip-layer"
            data-sky-chip-layer=""
            style={{
              opacity: chipOpacity,
              filter: chipFilter,
              scale: chipScale,
              visibility: settled ? "hidden" : "visible",
              pointerEvents: phase === "closed" ? "auto" : "none",
            }}
          >
            <div ref={chipStageRef} className="sky-chip-stage" data-sky-chip-stage="">
              <LiquidGlass
                className="pointer-events-none absolute inset-0 z-0"
                style={{ borderRadius: 9999 }}
                aria-hidden="true"
                material="clear"
                appearance={appearance}
                {...glassProps}
              />
              <button
                ref={chipBtnRef}
                type="button"
                className="sky-chip"
                onClick={openBar}
                aria-expanded={uiOpen}
                aria-label={t("sky.title")}
                title={t("sky.title")}
              >
                <span className="sky-bar-dot" data-status={status} aria-hidden="true" />
                <VoiceTrack className="sky-track-mini" active={phase === "closed" || phase === "closing"} registerRef={setBubble0} />
                <Mic size={13} aria-hidden="true" />
              </button>
            </div>
          </motion.div>

          {mounted ? (
            <div
              ref={boxRef}
              className="sky-box"
              role="region"
              aria-label={t("sky.title")}
              data-sky-bar=""
              data-mode={settled ? "rest" : "morph"}
            >
              <div className="sky-clip">
                <div ref={surfaceRef} className="sky-surface" aria-hidden="true">
                  <LiquidGlass
                    className="pointer-events-none absolute inset-0"
                    style={{ borderRadius: BOX_RADIUS }}
                    material="regular"
                    appearance={appearance}
                    {...glassProps}
                  />
                </div>
                <div ref={contentRef} className="sky-content">
                  <div className="sky-boxrow">
                    <span className="sky-bar-dot" data-status={status} aria-hidden="true" />
                    <div className="sky-boxtitle">
                      <span className="sky-bar-name">{t("sky.title")}</span>
                      <span
                        className="sky-bar-status"
                        title={`${statusDetail || lastSay} — ${modelLabel} · ${t("sky.tokens", { in: tokens.tin, out: tokens.tout })}`}
                      >
                        {statusLabel}
                        {steps > 0 ? ` · ${t("sky.steps", { n: steps })}` : ""}
                      </span>
                    </div>
                    <VoiceTrack className="sky-track-box" active={phase === "open" || phase === "opening"} registerRef={setBubble1} />
                    <input
                      ref={inputRef}
                      className="sky-bar-input"
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void runTask(text);
                        }
                      }}
                      placeholder={interim || t("sky.typeTask")}
                      aria-label={t("sky.typeTask")}
                    />
                    {/* the chat composer's orange glass mic button: mute/unmute */}
                    <GlassButton
                      variant="icon"
                      size="md"
                      active={listening}
                      onClick={toggleMic}
                      aria-label={listening ? t("sky.micStop") : t("sky.micStart")}
                      title={listening ? t("sky.micStop") : t("sky.micStart")}
                    >
                      {listening ? <MicOff size={16} /> : <Mic size={16} />}
                    </GlassButton>
                    <GlassButton
                      variant="icon"
                      size="md"
                      onClick={() => void runTask(text)}
                      disabled={!text.trim() || busy}
                      aria-label={t("sky.send")}
                      title={t("sky.send")}
                    >
                      <Send size={15} />
                    </GlassButton>
                    <GlassButton
                      variant="icon"
                      size="md"
                      tone="danger"
                      onClick={stopAll}
                      aria-label={t("sky.stop")}
                      title={`${t("sky.stop")} (Esc ×2)`}
                    >
                      <OctagonX size={16} />
                    </GlassButton>
                    {!standalone ? (
                      <button
                        type="button"
                        className="sky-ghost-btn"
                        onClick={openSettings}
                        aria-label={t("sky.openSettings")}
                        title={t("sky.openSettings")}
                      >
                        <Settings2 size={14} />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="sky-ghost-btn"
                      onClick={closeBar}
                      aria-label={t("common.close")}
                      title={t("common.close")}
                    >
                      <X size={14} />
                    </button>
                  </div>
                  {lastSay || translatedError ? (
                    <div className="sky-say" role={translatedError ? "alert" : undefined} title={translatedError || lastSay}>
                      {translatedError || lastSay}
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {pending ? (
        <div className="sky-confirm-backdrop" role="alertdialog" aria-modal="true" aria-label={t("sky.confirmTitle")}>
          <div className="sky-confirm-card">
            <h3 className="text-[14px] font-semibold">{t("sky.confirmTitle")}</h3>
            <p className="text-[12.5px] leading-relaxed text-[var(--muted-foreground)]">
              {t("sky.confirmBody", { action: describeAction(pending.action), reason: pending.reason })}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="sky-bar-btn"
                style={{ width: "auto", padding: "0 16px", borderRadius: 999 }}
                onClick={() => {
                  pending.resolve(false);
                  setPending(null);
                }}
              >
                {t("sky.deny")}
              </button>
              <button
                type="button"
                className="sky-bar-btn"
                data-active="true"
                style={{ width: "auto", padding: "0 16px", borderRadius: 999 }}
                onClick={() => {
                  pending.resolve(true);
                  setPending(null);
                }}
              >
                {t("sky.allow")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
