// SkyHarnex floating bar — top-center of the desktop, out of the way.
//
// Three settled states, all morphed with Harnex Studio's dock motion
// (features/studio/shell/dockMotion — the motion behind the AI chip at the
// bottom of Studio; one number `u`, closing is opening run backwards):
//
//   1. CLOSED — the 3D OpenHarnex logo (the same Logo3D as the sign-in
//      screen) with jelly stretch, sitting at the top of the desktop.
//   2. BAR — clicking the logo blooms a slim pill bar out of it: the chat
//      composer's orange GlassButton mic on the left, the real voice
//      waveform (SiriWave, three colours, driven by the live microphone)
//      in the middle, and a ⋯ button on the right. Pressing the mic while
//      recording (or Stop while the agent works) closes the bar back into
//      the logo with the same animation.
//   3. QUICK SETTINGS — the ⋯ button morphs the bar into a larger glass
//      panel with just what SkyHarnex needs: API key + Base URL, a real
//      Test (auto-detects the format, lists the provider's models with the
//      app's own free/paid classification, shows the free ones), pick one
//      and Apply. ✕ morphs straight back to the bar. (The full SkyHarnex
//      tab still lives in OpenHarnex Settings; ⋯ never opens that page.)
//
// The morph shape is a window with `overflow: hidden` clipping content laid
// out at its final size — nothing is stretched. No clip-path/opacity/filter
// goes on the shape itself (it would flatten the liquid glass inside).
//
// Rendered in its own frameless, always-on-top Electron window (hash route
// `#sky-overlay`, resized chip/bar/panel by the main process) so it never
// steals focus from the target app; the same component powers the preview.
import * as React from "react";
import {
  animate,
  motion,
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
  useTransform,
} from "framer-motion";
import { Mic, MicOff, MoreHorizontal, Square, X } from "lucide-react";
import { GlassButton } from "@/components/ui/glass-button";
import { LiquidGlass } from "@/components/ui/apple-tahoe-liquid-glass-button";
import { SiriWave } from "@/components/ui/siri-wave";
import { SoftBoundary } from "@/components/ui/soft-boundary";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { loadLogo3D } from "@/lib/preload";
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
import { listModels } from "@/lib/chatClient";
import { detectFormat } from "@/lib/detect";
import { isOpenRouterHost, isServerOnlyCorsHost, sanitizeApiKey } from "@/lib/http";
import { normalizeBaseUrl } from "@/lib/normalize";
import { resolveTier, suggestedMeta } from "@/lib/registry";
import { describeAction, type SkyAction } from "./types";
import { useSkyStore } from "./store";
import { SttError, startBlobStt, startBuiltinStt, startWebStt, sttDestination, type SttSession } from "./stt";
import { isSkyPreview, skyDesktop } from "./desktopBridge";
import { prettyModelName, useProvidersStore, type ProviderDraft } from "@/stores/providers";
import { useSettingsStore } from "@/stores/settings";
import { useUiStore } from "@/stores/ui";
import { useT } from "@/lib/i18n";
import type { ApiFormat, Capability, Provider, Tier } from "@/lib/types";

const LazyLogo3D = React.lazy(loadLogo3D);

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

type Phase = "closed" | "opening" | "open" | "closing";

const INSTANT = { duration: 0 } as const;
const blurPx = (px: number) => (px < 0.05 ? "none" : `blur(${px.toFixed(2)}px)`);
const BOX_RADIUS = 22;
/** Slim bar, only a little larger than the credits pill/menu. */
const BAR_WIDTH = 250;
const PANEL_WIDTH = 282;
/** The icon's glow field: the 3D canvas renders this big so the bloom can
 *  spread past the 56px icon (see `.sky-logo-glow`). */
const GLOW_FIELD = 200;
const ICON_SIZE = 56;

/** DockGeo plus the stage width used to centre the shape while morphing. */
type SkyGeo = DockGeo & { stageW: number };

/**
 * One chip↔box dock morph (Studio's BottomDock pattern, top-anchored): the
 * chip element sits at the top-centre of the stage and the box grows
 * downward out of it. `u` (0 = chip, 1 = box) drives everything; closing is
 * opening reversed, and a move interrupted half-way simply turns around.
 */
function useDockMorph(cfg: {
  stageRef: React.RefObject<HTMLDivElement | null>;
  chipRef: React.RefObject<HTMLDivElement | null>;
  boxRef: React.RefObject<HTMLDivElement | null>;
  contentRef: React.RefObject<HTMLDivElement | null>;
  surfaceRef?: React.RefObject<HTMLDivElement | null>;
  boxRadius: number;
  boxWidth: number;
}) {
  const reduce = useReducedMotion();
  const [open, setOpenState] = React.useState(false);
  const [phase, setPhase] = React.useState<Phase>("closed");
  const phaseRef = React.useRef<Phase>(phase);
  phaseRef.current = phase;
  const geo = React.useRef<SkyGeo>({
    chipW: 0,
    chipH: 0,
    chipBottom: 0,
    chipRadius: 14,
    boxW: 0,
    boxH: 0,
    boxRadius: cfg.boxRadius,
    stageW: 0,
  });

  const u = useMotionValue(0);
  const chipOpacity = useTransform(u, (v) => chipLayer(v).opacity);
  const chipFilter = useTransform(u, (v) => blurPx(chipLayer(v).blur));
  const chipScale = useTransform(u, (v) => chipLayer(v).scale);
  const bloom = useTransform(u, bloomLayer);

  const { stageRef, chipRef, boxRef, contentRef, surfaceRef, boxWidth, boxRadius } = cfg;

  // Written straight to the elements every frame (size, position, per-corner
  // radii, content placement) — React props would lag a frame behind.
  const paint = React.useCallback(
    (v: number) => {
      const el = boxRef.current;
      const content = contentRef.current;
      if (!el || !content || phaseRef.current === "open") return;
      const g = geo.current;
      const f = dockFrame(v, g);
      const s = el.style;
      s.width = `${f.width.toFixed(2)}px`;
      s.height = `${f.height.toFixed(2)}px`;
      // Centre within the STAGE (the layer the box is absolutely positioned
      // in) — the same space `margin-inline: auto` uses once settled. Centring
      // within `boxW` instead would leave the shape off-centre for the whole
      // morph and snap sideways the moment the styles are released.
      s.left = `${Math.max(0, (g.stageW - f.width) / 2).toFixed(2)}px`;
      s.top = `${Math.max(0, g.boxH - f.bottom - f.height).toFixed(2)}px`;
      s.borderRadius = f.radius.map((r) => `${r.toFixed(2)}px`).join(" ");
      content.style.width = `${g.boxW.toFixed(2)}px`;
      content.style.top = `${((f.height - g.boxH) / 2).toFixed(2)}px`;
      content.style.transform = `translateX(-50%) scale(${f.contentScale.toFixed(4)})`;
      content.style.opacity = f.contentOpacity.toFixed(3);
      content.style.filter = blurPx(f.contentBlur);
      const surface = surfaceRef?.current;
      if (surface) {
        // While CLOSING, keep the glass fully present until the shape has
        // nearly collapsed — the raw `fill` curve drops it ~35ms before the
        // end, which flashes as a glass-less box.
        const fill =
          phaseRef.current === "closing" ? Math.max(f.fill, Math.min(1, v / 0.06)) : f.fill;
        surface.style.opacity = fill.toFixed(3);
      }
    },
    [boxRef, contentRef, surfaceRef],
  );
  useMotionValueEvent(u, "change", paint);

  const measure = React.useCallback(() => {
    const stage = stageRef.current;
    const content = contentRef.current;
    const chip = chipRef.current;
    if (!stage || !content || !chip) return;
    const width = Math.min(boxWidth, stage.clientWidth);
    content.style.width = `${width}px`;
    const chipH = chip.offsetHeight;
    const boxH = content.offsetHeight;
    geo.current = {
      chipW: chip.offsetWidth,
      chipH,
      // The chip sits at the TOP of the stage; measured from the stage's
      // bottom edge (the box's bottom edge when open) it is boxH − chipH up.
      // dockFrame then grows the shape downward out of it.
      chipBottom: Math.max(0, boxH - chipH),
      chipRadius: Math.max(1, chipH / 2),
      boxW: width,
      boxH,
      boxRadius,
      stageW: stage.clientWidth,
    };
  }, [stageRef, contentRef, chipRef, boxWidth, boxRadius]);

  React.useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      geo.current = {
        ...geo.current,
        boxW: Math.min(boxWidth, el.clientWidth),
        stageW: el.clientWidth,
      };
      paint(u.get());
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [stageRef, boxWidth, paint, u]);

  React.useLayoutEffect(() => {
    setPhase((cur) =>
      open
        ? cur === "open" || cur === "opening"
          ? cur
          : "opening"
        : cur === "closed" || cur === "closing"
          ? cur
          : "closing",
    );
  }, [open]);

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
  }, [phase, u, reduce, measure, paint, stageRef]);

  // Settled open: plain CSS lays the box out again (it may grow, e.g. the
  // say line appearing) — a layout effect, so there is no frame in between.
  React.useLayoutEffect(() => {
    if (phase !== "open") return;
    boxRef.current?.removeAttribute("style");
    contentRef.current?.removeAttribute("style");
    surfaceRef?.current?.style.removeProperty("opacity");
    stageRef.current?.style.removeProperty("height");
  }, [phase, boxRef, contentRef, surfaceRef, stageRef]);

  React.useLayoutEffect(() => {
    if (phase !== "closed") return;
    stageRef.current?.style.removeProperty("height");
  }, [phase, stageRef]);

  const openMorph = React.useCallback(() => setOpenState(true), []);
  const closeMorph = React.useCallback(() => setOpenState(false), []);

  return {
    phase,
    mounted: phase !== "closed",
    settled: phase === "open",
    open: openMorph,
    close: closeMorph,
    chipOpacity,
    chipFilter,
    chipScale,
    bloom,
  };
}

function defaultAuthFor(format: ApiFormat): Provider["auth"] {
  if (format === "anthropic") return { header: "x-api-key", prefix: "" };
  if (format === "gemini") return { header: "x-goog-api-key", prefix: "" };
  return { header: "Authorization", prefix: "Bearer " };
}

function providerNameFromUrl(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^api\./, "");
    const label = host.split(".")[0] ?? host;
    return label ? label[0]!.toUpperCase() + label.slice(1) : "SkyHarnex provider";
  } catch {
    return "SkyHarnex provider";
  }
}

interface QuickModel {
  id: string;
  displayName: string;
  tier: Tier;
  contextWindow?: number;
  capabilities: Capability[];
  pricing?: { prompt: number; completion: number };
}

// Exactly the chat composer's liquid-glass material (PromptComposer stage:
// clear material, refraction 32, bezel 32) — same as the credits menu.
/** The site's main liquid-glass table — copied from PromptComposer (chat box)
 *  and CreditJellyGauge: identical numbers so the floating window carries the
 *  exact same material as the site. */
const GLASS_PROPS = {
  refraction: 32,
  bezel: 32,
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
/**
 * Desktop-only render of THE SAME material: inside a per-pixel transparent
 * layered window there is no in-document backdrop, so Chromium's SVG refract
 * path ("auto") refracts/blurs nothing and the clear material reads as empty
 * — and it is the most expensive backdrop in the tree on every frame. The
 * "frost" path is this material's own CSS render path (blur + saturate plus
 * the material's overlay/bezel), identical numbers and props — the only
 * render path that reads as glass on Windows. Not a new material.
 */
const GLASS_PROPS_DESKTOP = { ...GLASS_PROPS, mode: "frost" } as const;

export function SkyOverlay({ standalone = true }: { standalone?: boolean }) {
  const t = useT();
  const settings = useSkyStore((s) => s.settings);
  const status = useSkyStore((s) => s.status);
  const lastSay = useSkyStore((s) => s.lastSay);
  const agent = useSkyStore((s) => s.agent);
  const setStatus = useSkyStore((s) => s.setStatus);
  const setSay = useSkyStore((s) => s.setSay);
  const loadSky = useSkyStore((s) => s.load);
  const skyUpdate = useSkyStore((s) => s.update);
  const providers = useProvidersStore((s) => s.providers);
  const getKey = useProvidersStore((s) => s.getKey);
  const createProvider = useProvidersStore((s) => s.createProvider);
  const updateProvider = useProvidersStore((s) => s.updateProvider);
  const addModels = useProvidersStore((s) => s.addModels);
  const proxyUrl = useSettingsStore((s) => s.settings.proxyUrl);

  const [listening, setListening] = React.useState(false);
  const [interim, setInterim] = React.useState("");
  const [errorText, setErrorText] = React.useState("");
  const [steps, setSteps] = React.useState(0);
  const [pending, setPending] = React.useState<PendingConfirm | null>(null);
  const stopRef = React.useRef<(() => void) | null>(null);
  const translatedError = useErrorText(errorText);

  // ── morphs: logo→bar and bar→panel ─────────────────────────────────────────
  const stageRef = React.useRef<HTMLDivElement>(null);
  const logoMeasureRef = React.useRef<HTMLDivElement>(null);
  const logoBtnRef = React.useRef<HTMLButtonElement>(null);
  const barBoxRef = React.useRef<HTMLDivElement>(null);
  const barContentRef = React.useRef<HTMLDivElement>(null);
  const barSurfaceRef = React.useRef<HTMLDivElement>(null);
  const panelBoxRef = React.useRef<HTMLDivElement>(null);
  const panelContentRef = React.useRef<HTMLDivElement>(null);
  const panelSurfaceRef = React.useRef<HTMLDivElement>(null);
  const dotsBtnRef = React.useRef<HTMLButtonElement>(null);
  const keyInputRef = React.useRef<HTMLInputElement>(null);

  const barMorph = useDockMorph({
    stageRef,
    chipRef: logoMeasureRef,
    boxRef: barBoxRef,
    contentRef: barContentRef,
    surfaceRef: barSurfaceRef,
    boxRadius: BOX_RADIUS,
    boxWidth: BAR_WIDTH,
  });
  const panelMorph = useDockMorph({
    stageRef,
    chipRef: barBoxRef,
    boxRef: panelBoxRef,
    contentRef: panelContentRef,
    surfaceRef: panelSurfaceRef,
    boxRadius: BOX_RADIUS,
    boxWidth: PANEL_WIDTH,
  });
  const barPhaseRef = React.useRef(barMorph.phase);
  barPhaseRef.current = barMorph.phase;
  const panelPhaseRef = React.useRef(panelMorph.phase);
  panelPhaseRef.current = panelMorph.phase;

  const reduce = useReducedMotion();

  // Jelly stretch (the credits pill's material behaviour): on the logo chip,
  // on the bar at rest, and on the panel at rest.
  React.useEffect(() => {
    const el = logoMeasureRef.current;
    if (!el) return;
    return attachJellyStretch(el, el, {});
  }, []);
  React.useEffect(() => {
    if (!barMorph.settled || panelMorph.mounted) return;
    const el = barBoxRef.current;
    if (!el) return;
    return attachJellyStretch(el, el, { ignoreInteractiveChildren: true });
  }, [barMorph.settled, panelMorph.mounted]);
  React.useEffect(() => {
    if (!panelMorph.settled) return;
    const el = panelBoxRef.current;
    if (!el) return;
    return attachJellyStretch(el, el, { ignoreInteractiveChildren: true });
  }, [panelMorph.settled]);

  // Desktop overlay window tracks the settled state (chip / bar / panel).
  React.useEffect(() => {
    void skyDesktop()?.setOverlaySize?.(panelMorph.mounted ? "panel" : barMorph.mounted ? "bar" : "chip");
  }, [panelMorph.mounted, barMorph.mounted]);

  // Desktop overlay window: transparent areas pass clicks to the app beneath
  // (navbar / credits menu). Hovering the icon or a box re-enables capture,
  // so only what is actually visible ever intercepts the mouse.
  const hoverRef = React.useRef(false);
  const setHover = React.useCallback((hovering: boolean) => {
    if (hoverRef.current === hovering) return;
    hoverRef.current = hovering;
    void skyDesktop()?.setOverlayClickThrough?.(!hovering);
  }, []);
  React.useEffect(() => {
    void skyDesktop()?.setOverlayClickThrough?.(true);
    return () => {
      hoverRef.current = false;
      void skyDesktop()?.setOverlayClickThrough?.(false);
    };
  }, []);

  // In the in-app preview the logo blooms into the bar once on mount.
  React.useEffect(() => {
    if (standalone) return;
    const id = window.setTimeout(() => barMorph.open(), 900);
    return () => window.clearTimeout(id);
  }, [standalone, barMorph.open]);

  // Focus hand-offs, Studio-dock style.
  const prevBarPhase = React.useRef(barMorph.phase);
  React.useEffect(() => {
    if (prevBarPhase.current === "closing" && barMorph.phase === "closed") {
      logoBtnRef.current?.focus({ preventScroll: true });
    }
    prevBarPhase.current = barMorph.phase;
  }, [barMorph.phase]);
  const prevPanelPhase = React.useRef(panelMorph.phase);
  React.useEffect(() => {
    if (panelMorph.phase === "open") keyInputRef.current?.focus({ preventScroll: true });
    if (prevPanelPhase.current === "closing" && panelMorph.phase === "closed") {
      dotsBtnRef.current?.focus({ preventScroll: true });
    }
    prevPanelPhase.current = panelMorph.phase;
  }, [panelMorph.phase]);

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

  const waveColors =
    appearance === "dark"
      ? ({
          a: [1.0, 0.52, 0.08] as [number, number, number],
          b: [0.58, 0.35, 1.0] as [number, number, number],
          c: [1.0, 1.0, 1.0] as [number, number, number],
        })
      : ({
          a: [0.92, 0.42, 0.05] as [number, number, number],
          b: [0.48, 0.25, 0.95] as [number, number, number],
          c: [0.16, 0.14, 0.26] as [number, number, number],
        });

  // ── voice level → the Siri wave ────────────────────────────────────────────
  const levelRef = React.useRef(0.06);

  // While the mic is live, the level follows the real microphone (AnalyserNode
  // RMS); silence decays to a calm idle line. If no mic stream is available
  // (preview sandbox, denied permission) a smooth simulated level keeps the
  // wave alive for review — it never pretends to transcribe.
  React.useEffect(() => {
    let raf = 0;
    let cancelled = false;
    let level = 0.06;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    const samples = new Uint8Array(512);

    const tick = () => {
      if (cancelled) return;
      const now = performance.now() / 1000;
      if (listening) {
        let target: number;
        if (analyser) {
          analyser.getByteTimeDomainData(samples);
          let sum = 0;
          for (let i = 0; i < samples.length; i++) {
            const d = (samples[i]! - 128) / 128;
            sum += d * d;
          }
          target = Math.min(1, Math.sqrt(sum / samples.length) * 3.4 + 0.05);
        } else {
          target =
            0.42 + 0.26 * Math.sin(now * 2.3) * Math.sin(now * 0.9 + 1.7) + 0.12 * Math.sin(now * 7.1);
        }
        level += (Math.max(0.05, target) - level) * 0.3;
      } else {
        level += (0.06 + 0.015 * Math.sin(now * 1.4) - level) * 0.08;
      }
      levelRef.current = level;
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
          const AC =
            window.AudioContext ??
            (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (!AC) return;
          ctx = new AC();
          analyser = ctx.createAnalyser();
          analyser.fftSize = 1024;
          ctx.createMediaStreamSource(s).connect(analyser);
        })
        .catch(() => {
          analyser = null; // simulated fallback drives the wave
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

  const stopAll = React.useCallback(() => {
    agent?.stop("stopped by user");
    stopRef.current?.();
    stopRef.current = null;
    setListening(false);
    setStatus("stopped");
    pending?.resolve(false);
    setPending(null);
    // Stop closes the bar — the reverse of the Studio dock's opening.
    barMorph.close();
  }, [agent, pending, setStatus, barMorph.close]);

  const runTask = React.useCallback(
    async (instruction: string) => {
      if (!agent || !instruction.trim()) return;
      setErrorText("");
      setSteps(0);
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
      if (result.error) {
        setErrorText(result.error);
      } else {
        // Task done: bloom back into the logo (errors stay open to be read).
        window.setTimeout(() => {
          if (useSkyStore.getState().status === "done") barMorph.close();
        }, 1500);
      }
    },
    [agent, getKey, proxyUrl, setSay, setStatus, barMorph.close],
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
    let destination = sttDestination(s);
    // The "browser-service" STT backend (the shipped default) is Chromium's
    // speech service, which does not exist inside the desktop shell — every
    // attempt resolved to "No speech was heard. Hold push-to-talk…". On
    // desktop, route voice to the built-in offline whisper instead (the
    // model downloads once from the SkyHarnex settings → Voice section).
    if (destination === "browser-service" && typeof window !== "undefined" && window.skyDesktop) {
      destination = "device";
    }
    const begin = (started: { session: SttSession; done: Promise<string> }) => {
      stopRef.current = started.session.stop;
      setListening(true);
      setStatus("listening");
      void started.done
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
    };
    if (destination === "browser-service") {
      begin(
        startWebStt(s, (txt) => {
          setInterim(txt);
        }),
      );
      return;
    }
    // Built-in whisper (sky.8): mic → PCM16 chunks → the native helper's
    // whisper runtime. Nothing leaves the machine.
    if (destination === "device") {
      begin(
        startBuiltinStt(s, (txt) => {
          setInterim(txt);
        }),
      );
      return;
    }
    // Local Whisper server / cloud transcription: record one clip with
    // MediaRecorder, then transcribe it at the configured destination (the
    // settings panel states where the audio goes before first use).
    void (async () => {
      let baseUrl = "";
      let apiKey: string | null = null;
      if (destination === "cloud") {
        const provider = useProvidersStore
          .getState()
          .providers.find((p) => p.id === s.providerId);
        const key = provider ? await getKey(provider.id).catch(() => null) : null;
        if (!provider || !key) {
          setErrorText("sttFailed");
          setSay(t("sky.sttFailed"));
          return;
        }
        baseUrl = provider.baseUrl;
        apiKey = key;
      }
      begin(
        startBlobStt(
          s,
          (txt) => {
            setInterim(txt);
          },
          { baseUrl, apiKey },
        ),
      );
    })();
  }, [listening, runTask, setSay, setStatus, status, t, getKey]);

  const busyAgent = status === "thinking" || status === "acting" || status === "confirming";

  // The one button on the left: record → press again stops, submits and
  // closes; while the agent works it becomes Stop (and closes).
  const micOrStop = React.useCallback(() => {
    if (listening) {
      toggleMic();
      barMorph.close();
      return;
    }
    if (busyAgent) {
      stopAll();
      return;
    }
    toggleMic();
  }, [listening, toggleMic, busyAgent, stopAll, barMorph.close]);

  // Esc priority: panel → bar → agent kill-switch semantics preserved.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      if (panelPhaseRef.current === "open" || panelPhaseRef.current === "opening") {
        panelMorph.close();
        return;
      }
      if (agent?.onEscape()) {
        setStatus("stopped");
        barMorph.close();
        return;
      }
      if (barPhaseRef.current === "open") barMorph.close();
    };
    window.addEventListener("keydown", onKey);
    const unsubscribe = skyDesktop()?.onKillSwitch(() => {
      agent?.stop("Esc pressed twice (system)");
      setStatus("stopped");
      panelMorph.close();
      barMorph.close();
    });
    return () => {
      window.removeEventListener("keydown", onKey);
      unsubscribe?.();
    };
  }, [agent, setStatus, barMorph.close, panelMorph.close]);

  // ── quick settings panel (⋯) ───────────────────────────────────────────────
  const [pBase, setPBase] = React.useState("");
  const [pKey, setPKey] = React.useState("");
  const [pTesting, setPTesting] = React.useState(false);
  const [pSaving, setPSaving] = React.useState(false);
  const [pError, setPError] = React.useState("");
  const [pModels, setPModels] = React.useState<QuickModel[]>([]);
  const [pSelected, setPSelected] = React.useState("");
  const [pDetected, setPDetected] = React.useState<{ format: ApiFormat; baseUrl: string } | null>(null);
  const pKeyUsedRef = React.useRef("");

  const freeModels = pModels.filter((m) => m.tier === "free");
  const visibleModels = freeModels.length > 0 ? freeModels : pModels;

  // Prefill the Base URL from the provider SkyHarnex currently uses.
  React.useEffect(() => {
    if (panelMorph.phase !== "opening") return;
    const pid = useSkyStore.getState().settings.providerId;
    const current = useProvidersStore.getState().providers.find((p) => p.id === pid);
    if (current) setPBase((prev) => prev || current.baseUrl);
  }, [panelMorph.phase]);

  const findExistingProvider = React.useCallback(
    (url: string) => {
      const norm = url.trim().replace(/\/+$/, "");
      return providers.find((p) => p.baseUrl.replace(/\/+$/, "") === norm);
    },
    [providers],
  );

  const invalidateTest = React.useCallback(() => {
    setPModels([]);
    setPSelected("");
    setPDetected(null);
    setPError("");
  }, []);

  const testQuick = React.useCallback(async () => {
    const base = pBase.trim();
    if (!base || pTesting) return;
    setPTesting(true);
    setPError("");
    setPModels([]);
    setPSelected("");
    setPDetected(null);
    try {
      // Resolve the key: typed value first, else the stored key of the
      // provider already saved for this Base URL (never shown in the field).
      let key = sanitizeApiKey(pKey);
      if (!key) {
        const existing = findExistingProvider(base);
        if (existing) key = sanitizeApiKey((await getKey(existing.id)) ?? "");
      }
      pKeyUsedRef.current = key;

      const detected = await detectFormat({
        baseUrl: base,
        apiKey: key,
        extraHeaders: {},
        proxyUrl: proxyUrl || undefined,
        useProxy: false,
      });
      if (!detected.format) throw new Error(detected.error ?? "No compatible models endpoint answered.");
      const format = detected.format;
      const normalizedUrl = normalizeBaseUrl(detected.baseUrl || base, format).baseUrl || base;
      setPDetected({ format, baseUrl: normalizedUrl });

      const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i.test(base);
      const openRouter = isOpenRouterHost(normalizedUrl);

      let rawList: Awaited<ReturnType<typeof listModels>>;
      try {
        const tempProvider: Provider = {
          id: "sky-quick-temp",
          name: providerNameFromUrl(normalizedUrl),
          baseUrl: normalizedUrl,
          apiFormat: format,
          auth: defaultAuthFor(format),
          extraHeaders: {},
          timeoutMs: 45000,
          useProxy: isServerOnlyCorsHost(normalizedUrl),
          enabled: true,
          favorite: false,
          order: 0,
          paths: {},
          hasKey: !!key,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        rawList = await listModels(tempProvider, key, proxyUrl || undefined);
      } catch {
        // Fall back to whatever the format probe already enumerated.
        rawList = (detected.models ?? []).map((id) => ({ id }));
      }
      if (rawList.length === 0) throw new Error("No models returned by this endpoint.");

      // Same free/paid classification the Providers wizard uses.
      const mapped: QuickModel[] = rawList.map((model) => {
        const meta = suggestedMeta(model.id, { baseUrl: normalizedUrl });
        const explicitFreeTag =
          /(?::free|\/free|-free)$/i.test(model.id) || model.id.toLowerCase().includes(":free");
        const tier: Tier = isLocal
          ? "free"
          : openRouter
            ? explicitFreeTag
              ? "free"
              : "paid"
            : resolveTier({
                modelId: model.id,
                pricing: model.pricing ?? meta.pricing,
                provider: { baseUrl: normalizedUrl },
              });
        return {
          id: model.id,
          displayName: model.name || prettyModelName(model.id),
          tier,
          contextWindow: model.contextWindow ?? meta.contextWindow,
          capabilities: meta.capabilities,
          pricing: model.pricing,
        };
      });
      setPModels(mapped);
      const firstFree = mapped.find((m) => m.tier === "free");
      setPSelected(firstFree?.id ?? mapped[0]!.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setPError(`${t("providers.testFail")} — ${msg}`);
    } finally {
      setPTesting(false);
    }
  }, [pBase, pKey, pTesting, proxyUrl, findExistingProvider, getKey, t]);

  const applyQuick = React.useCallback(async () => {
    const model = pModels.find((m) => m.id === pSelected);
    if (!model || !pDetected || pSaving) return;
    setPSaving(true);
    setPError("");
    try {
      const { format, baseUrl } = pDetected;
      const key = pKeyUsedRef.current;
      const payload: ProviderDraft = {
        name: providerNameFromUrl(baseUrl),
        baseUrl,
        apiFormat: format,
        auth: defaultAuthFor(format),
        extraHeaders: {},
        timeoutMs: 45000,
        useProxy: isServerOnlyCorsHost(baseUrl),
        paths: {},
        enabled: true,
      };
      const existing = findExistingProvider(baseUrl);
      let providerId = existing?.id;
      if (existing) {
        await updateProvider(existing.id, payload, key || undefined);
      } else {
        const created = await createProvider(payload, key || undefined);
        providerId = created.id;
      }
      await addModels(providerId!, [
        {
          modelId: model.id,
          displayName: model.displayName,
          contextWindow: model.contextWindow,
          capabilities: model.capabilities,
          tier: model.tier,
          pricing: model.pricing,
        },
      ]);
      await skyUpdate({ providerId: providerId!, modelId: model.id });
      setSay(t("settings.saved"));
      panelMorph.close();
    } catch (err) {
      setPError(err instanceof Error ? err.message : String(err));
    } finally {
      setPSaving(false);
    }
  }, [pModels, pSelected, pDetected, pSaving, findExistingProvider, updateProvider, createProvider, addModels, skyUpdate, setSay, t, panelMorph.close]);

  // ── sky.8 overlay-size sequencing ─────────────────────────────────
  // The size-jump bug: the morph measures against the overlay *window*
  // (stage.clientWidth). If the window is still the old size at measure
  // time, the box is computed small and only "grows" when the desktop
  // setBounds lands later. setOverlaySize resolves once the window has
  // actually been resized, so awaiting it BEFORE opening/closing the
  // morph gives a clean, correctly-sized animation from frame one.
  const resizeThen = React.useCallback(
    (size: "chip" | "bar" | "panel", fn: () => void) => {
      let pending: unknown;
      try {
        pending = skyDesktop()?.setOverlaySize?.(size);
      } catch {
        pending = undefined;
      }
      void Promise.resolve(pending).then(fn, fn);
    },
    [],
  );
  const openBar = React.useCallback(() => resizeThen("bar", barMorph.open), [resizeThen, barMorph.open]);
  const closeBarToChip = React.useCallback(() => resizeThen("chip", barMorph.close), [resizeThen, barMorph.close]);
  const openPanel = React.useCallback(() => resizeThen("panel", panelMorph.open), [resizeThen, panelMorph.open]);
  const closePanelToBar = React.useCallback(() => resizeThen("bar", panelMorph.close), [resizeThen, panelMorph.close]);
  const closeEverything = React.useCallback(() => {
    resizeThen("bar", panelMorph.close);
    window.setTimeout(() => resizeThen("chip", barMorph.close), 520);
  }, [resizeThen, panelMorph.close, barMorph.close]);

  const sayLine = translatedError || (listening && interim ? interim : "") || lastSay;

  const micLabel = listening ? t("sky.micStop") : busyAgent ? t("sky.stop") : t("sky.micStart");

  return (
    <>
      <div
        className="sky-root"
        data-sky-overlay
        data-surface={isSkyPreview() ? "web" : "desktop"}
        role="toolbar"
        aria-label={t("sky.title")}
      >
        <div
          ref={stageRef}
          className="sky-stage"
          data-bar-mounted={barMorph.mounted || undefined}
          data-panel-mounted={panelMorph.mounted || undefined}
        >
          <motion.div aria-hidden="true" className="sky-bloom" style={{ opacity: barMorph.bloom }} />
          <motion.div aria-hidden="true" className="sky-bloom" style={{ opacity: panelMorph.bloom }} />

          {/* closed state: the 3D OpenHarnex logo (sign-in screen) + jelly */}
          <motion.div
            className="sky-logo-layer"
            data-sky-chip-layer=""
            style={{
              opacity: barMorph.chipOpacity,
              filter: barMorph.chipFilter,
              scale: barMorph.chipScale,
              visibility: barMorph.settled ? "hidden" : "visible",
              // The layer spans the whole stage — it must never eat clicks
              // meant for the app's navbar underneath; only the icon itself
              // (the wrap below) is interactive.
              pointerEvents: "none",
            }}
          >
            <div
              ref={logoMeasureRef}
              className="sky-logo-wrap"
              style={{ pointerEvents: barMorph.phase === "closed" ? "auto" : "none" }}
            >
              <button
                ref={logoBtnRef}
                type="button"
                className="sky-logo-btn"
                onClick={openBar}
                onPointerEnter={() => setHover(true)}
                onPointerLeave={() => setHover(false)}
                aria-expanded={barMorph.mounted}
                aria-label={t("sky.title")}
                title={t("sky.title")}
              >
                {/* Oversized glow field: the bloom + atmosphere may spread
                    past the icon instead of being cut at its box. The soft
                    radial mask removes any visible frame edge (wide on the
                    web; on desktop it hugs the icon so the glow dies before
                    the overlay window edge). */}
                <span className="sky-logo-glow" aria-hidden="true">
                  <SoftBoundary fallback={<img src="/brand/hx-glass-logo.png" alt="" className="sky-logo-img" />}>
                    <React.Suspense fallback={<img src="/brand/hx-glass-logo.png" alt="" className="sky-logo-img" />}>
                      <LazyLogo3D
                        paused={barMorph.phase !== "closed"}
                        autoRotate={!reduce}
                        autoRotateSpeed={7}
                        glowIntensity={0.85}
                        frostiness={0.245}
                        thickness={1.28}
                        sculptureScale={ICON_SIZE / GLOW_FIELD}
                        enableZoom={false}
                      />
                    </React.Suspense>
                  </SoftBoundary>
                </span>
                {status !== "idle" ? <span className="sky-logo-dot" data-status={status} aria-hidden="true" /> : null}
              </button>
            </div>
          </motion.div>

          {barMorph.mounted ? (
            <motion.div
              className="sky-bar-layer"
              style={{
                opacity: panelMorph.chipOpacity,
                filter: panelMorph.chipFilter,
                scale: panelMorph.chipScale,
                visibility: panelMorph.settled ? "hidden" : "visible",
                // Layer spans the stage — transparent parts must not block
                // the navbar; the box below carries the interactivity.
                pointerEvents: "none",
              }}
            >
              <div
                ref={barBoxRef}
                className="sky-box sky-bar-box"
                data-mode={barMorph.settled ? "rest" : "morph"}
                data-sky-bar=""
                style={{ pointerEvents: panelMorph.mounted ? "none" : "auto" }}
                onPointerEnter={() => setHover(true)}
                onPointerLeave={() => setHover(false)}
              >
                <div className="sky-clip">
                  <div ref={barSurfaceRef} className="sky-surface" aria-hidden="true">
                    {/* Glass material copied verbatim from the site's main
                        liquid glass (PromptComposer chat box / CreditJellyGauge):
                        material="clear" + the refraction/bezel table below. */}
                    <LiquidGlass
                      className="pointer-events-none absolute inset-0"
                      style={{ borderRadius: BOX_RADIUS }}
                      material="clear"
                      appearance={appearance}
                      {...(isSkyPreview() ? GLASS_PROPS : GLASS_PROPS_DESKTOP)}
                    />
                  </div>
                  <div ref={barContentRef} className="sky-content">
                    <div className="sky-boxrow">
                      <GlassButton
                        variant="icon"
                        size="md"
                        active={listening}
                        onClick={micOrStop}
                        aria-label={micLabel}
                        title={micLabel}
                      >
                        {listening ? <MicOff size={16} /> : busyAgent ? <Square size={14} /> : <Mic size={16} />}
                      </GlassButton>
                      <span className="sky-divider" aria-hidden="true" />
                      <span className="sky-wave-wrap">
                        <SiriWave
                          levelRef={levelRef}
                          active={!panelMorph.mounted}
                          colorA={waveColors.a}
                          colorB={waveColors.b}
                          colorC={waveColors.c}
                        />
                      </span>
                      <span className="sky-divider" aria-hidden="true" />
                      <button
                        ref={dotsBtnRef}
                        type="button"
                        className="sky-dots-btn"
                        onClick={openPanel}
                        aria-label={t("sky.quick.open")}
                        title={t("sky.quick.open")}
                      >
                        <MoreHorizontal size={18} />
                      </button>
                      <button
                        type="button"
                        className="sky-dots-btn"
                        onClick={closeBarToChip}
                        aria-label={t("common.close")}
                        title={t("common.close")}
                      >
                        <X size={16} />
                      </button>
                    </div>
                    {sayLine ? (
                      <div className="sky-say" role={translatedError ? "alert" : undefined} title={sayLine}>
                        {sayLine}
                        {steps > 0 && lastSay ? ` · ${t("sky.steps", { n: steps })}` : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            </motion.div>
          ) : null}

          {panelMorph.mounted ? (
            <div
              ref={panelBoxRef}
              className="sky-box sky-panel-box"
              data-mode={panelMorph.settled ? "rest" : "morph"}
              role="region"
              aria-label={t("sky.quick.open")}
              onPointerEnter={() => setHover(true)}
              onPointerLeave={() => setHover(false)}
            >
              <div className="sky-clip">
                <div ref={panelSurfaceRef} className="sky-surface" aria-hidden="true">
                  {/* Same chat-box glass material as the bar surface. */}
                  <LiquidGlass
                    className="pointer-events-none absolute inset-0"
                    style={{ borderRadius: BOX_RADIUS }}
                    material="clear"
                    appearance={appearance}
                    {...(isSkyPreview() ? GLASS_PROPS : GLASS_PROPS_DESKTOP)}
                  />
                </div>
                <div
                  ref={panelContentRef}
                  className="sky-content sky-panel-content"
                  onKeyDownCapture={(e) => {
                    if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                      e.stopPropagation();
                      closePanelToBar();
                    }
                  }}
                >
                  <div className="sky-panel-head">
                    <div>
                      <div className="sky-panel-title">{t("sky.title")}</div>
                      <div className="sky-panel-sub">{t("sky.quick.title")}</div>
                    </div>
                    <button
                      type="button"
                      className="sky-ghost-btn"
                      onClick={closePanelToBar}
                      aria-label={t("common.close")}
                      title={t("common.close")}
                    >
                      <X size={14} />
                    </button>
                  </div>

                  <div className="sky-field">
                    <Label htmlFor="sky-quick-base" className="text-[12px]">
                      {t("providers.baseUrl")}
                    </Label>
                    <Input
                      id="sky-quick-base"
                      dir="ltr"
                      value={pBase}
                      onChange={(e) => {
                        setPBase(e.target.value);
                        if (pModels.length) invalidateTest();
                      }}
                      placeholder="https://api.example.com/v1"
                      autoComplete="off"
                      spellCheck={false}
                      className="text-left"
                    />
                  </div>

                  <div className="sky-field">
                    <Label htmlFor="sky-quick-key" className="text-[12px]">
                      {t("providers.apiKey")}
                    </Label>
                    <Input
                      ref={keyInputRef}
                      id="sky-quick-key"
                      dir="ltr"
                      type="password"
                      value={pKey}
                      onChange={(e) => {
                        setPKey(e.target.value);
                        if (pModels.length) invalidateTest();
                      }}
                      placeholder="sk-…"
                      autoComplete="off"
                      spellCheck={false}
                      className="text-left"
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <GlassButton
                      variant="pill"
                      size="md"
                      onClick={() => void testQuick()}
                      disabled={pTesting || !pBase.trim()}
                    >
                      {pTesting ? t("common.testing") : t("common.test")}
                    </GlassButton>
                    {pModels.length > 0 ? (
                      <span className="sky-panel-note">
                        {freeModels.length > 0
                          ? `${t("sky.quick.freeModels")} · ${freeModels.length}`
                          : t("sky.quick.noFree")}
                      </span>
                    ) : null}
                  </div>

                  {visibleModels.length > 0 ? (
                    <div className="sky-panel-list" role="radiogroup" aria-label={t("sky.quick.freeModels")}>
                      {visibleModels.map((m) => (
                        <label
                          key={m.id}
                          className="sky-panel-model"
                          data-selected={pSelected === m.id || undefined}
                        >
                          <input
                            type="radio"
                            name="sky-quick-model"
                            checked={pSelected === m.id}
                            onChange={() => setPSelected(m.id)}
                          />
                          <span className="sky-panel-model-name">{m.displayName}</span>
                          <span className="sky-panel-model-id" dir="ltr">
                            {m.id}
                          </span>
                        </label>
                      ))}
                    </div>
                  ) : null}

                  {pError ? (
                    <p className="sky-panel-error" role="alert">
                      {pError}
                    </p>
                  ) : null}

                  <div className="sky-panel-foot">
                    <button type="button" className="sky-link-btn" onClick={closeEverything}>
                      {t("sky.quick.closeBar")}
                    </button>
                    <GlassButton
                      variant="pill"
                      size="md"
                      onClick={() => void applyQuick()}
                      disabled={!pSelected || pSaving}
                    >
                      {t("sky.quick.apply")}
                    </GlassButton>
                  </div>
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
