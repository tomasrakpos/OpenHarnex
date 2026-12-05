// Reusable UI primitive prompt-composer; adjust its default appearance and behavior here.
import * as React from "react";
import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { ArrowUp, ChevronDown, Coins, Cpu, Loader2, Paperclip, Route } from "lucide-react";
import { OpenHarnexModelIcon } from "@/components/Logo";
import { LiquidGlass } from "@/components/ui/apple-tahoe-liquid-glass-button";
import { GlassButton } from "@/components/ui/glass-button";
import { MorphMenu, type MorphMenuItem } from "@/components/ui/morph-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SORT_CLOSE_EASE, SORT_OPEN_EASE } from "@/lib/sortMenuMotion";
import { preloadChatSurfaces } from "@/lib/preload";
import { useJellyStretch } from "@/lib/useJellyStretch";
import type { Tier } from "@/lib/types";
import { SLASH_BUILTINS, filterSlashCommands, type SlashCommand } from "@/lib/slashCommands";

/*
 * Prompt Composer: the liquid-glass prompt box of an AI app builder. The
 * placeholder types example prompts out and deletes them again; platform
 * chips are a radio group; the model picker is a real menu (arrow keys,
 * Escape); attachments go through a real file input and show as removable
 * chips; the send button breathes once there is something to send. Enter
 * sends, Shift + Enter breaks the line.
 *
 * Adapted for OpenHarnex:
 * - No Next.js directives; plain React 18 + Vite.
 * - Simulated build log is opt-in (`simulate`, default false) and unused by the app.
 * - Models are controlled real rows (`PromptComposerModel`) instead of strings.
 * - Attachments are controlled real `Attachment` rows, not file-name strings.
 * - Platform chips are hidden unless `showPlatforms` is set (OpenHarnex is not an app builder).
 * - Colours come from the app design tokens, so light/dark and RTL work.
 */

export type ComposerIcon =
  | "spark"
  | "eye"
  | "code"
  | "chat"
  | "phone"
  | "rocket"
  | "window"
  | "bars"
  | "game"
  | "bolt";

export type ComposerAccent = "app" | "ice" | "ember" | "lime";

export type ComposerPlatform = {
  label: string;
  icon: ComposerIcon;
};

export type PromptComposerModel = {
  /** Stable row id of the model or router (`router::...`). */
  id: string;
  label: string;
  /** Secondary line in the menu, e.g. the provider name. */
  note?: string;
  /** Detected Free / Paid / Unknown tier of this model. */
  tier?: Tier;
  /** True when the model belongs to a user-added (BYOK) provider. */
  userAdded?: boolean;
  /** True when this option represents a user-facing Free Model Router. */
  isRouter?: boolean;
  /** True for native OpenHarnex models backed by an admin router (custom brand icon, no router badge). */
  isNativeBrand?: boolean;
  /** Number of currently active free models behind this router. */
  routerActiveCount?: number;
  /** True when the option cannot be selected (e.g. router with 0 active models). */
  disabled?: boolean;
};

export type PromptComposerAttachment = {
  id: string;
  name: string;
  /** Optional badge, e.g. the attachment kind. */
  kind?: string;
};

export type ComposerSubmit = {
  prompt: string;
  modelId: string;
  platform: string;
  files: string[];
};

export interface PromptComposerProps {
  /** Example prompts the placeholder types out, one after another. */
  prompts?: string[];
  /** Shown instead of the typing examples while the field has focus. */
  placeholder?: string;
  platforms?: ComposerPlatform[];
  /** Hide the app-builder platform chips. Default: false (hidden). */
  showPlatforms?: boolean;
  models?: PromptComposerModel[];
  /** Keep the composer expanded even when idle (used on the Lobby). */
  alwaysExpanded?: boolean;
  /** Controlled selected model row id. */
  modelId?: string;
  onModelChange?: (modelId: string) => void;
  /** One line under each model in the menu. Overrides `note` when present. */
  modelNotes?: string[];
  /** Steps of the demo build log (only used when `simulate` is on). */
  buildSteps?: string[];
  /** Play the build log and preview after sending. Off by default. */
  simulate?: boolean;
  /** The keyboard hint under the box. */
  hint?: boolean;
  hintText?: React.ReactNode;
  accent?: ComposerAccent;
  /** Pending attachments belonging to the active chat. */
  attachments?: PromptComposerAttachment[];
  attachPending?: boolean;
  onAttach?: (files: File[]) => void | Promise<void>;
  /** Hide the paperclip (and its file input) for surfaces that only take text, e.g. Studio's AI box. */
  hideAttach?: boolean;
  onRemoveAttachment?: (id: string) => void;
  /** Increment to focus the textarea (used by the global shortcut). */
  focusSignal?: number;
  /** Controlled prompt text. Omit to let the composer own it. */
  value?: string;
  onChange?: (text: string) => void;
  /**
   * Slash commands offered when the prompt starts with "/". Defaults to the
   * built-in engineering shortcuts; pass your own list (e.g. presets-derived
   * commands + builtins) or [] to disable the menu entirely.
   */
  slashCommands?: SlashCommand[];
  /** True while a response is streaming: the send button becomes Stop. */
  streaming?: boolean;
  onStop?: () => void;
  stopLabel?: string;
  /**
   * Controls rendered at the start of the left action row, before the built-in
   * attach button (e.g. the microphone). Keep them 32×32 for a compact row.
   */
  leadingActions?: React.ReactNode;
  /**
   * Controls rendered after the built-in attach button, still in the left
   * action row (e.g. the settings / parameters menu).
   */
  trailingActions?: React.ReactNode;
  /**
   * Compact control rendered on the right, immediately before the model pill
   * (e.g. the reasoning / intelligence level picker).
   */
  modelLeading?: React.ReactNode;
  /**
   * Optional decorative overlay anchored to `.ppc-stage` (e.g. Lobby's
   * `PixelMascot`) so it rides with the composer rim as it opens and closes.
   */
  stageOverlay?: React.ReactNode;
  /**
   * Reserve the expanded idle height on the outer wrapper so vertically
   * centered parents (like the Lobby hero) do not shift when the pill opens.
   */
  reserveExpandedHeight?: boolean;
  disabled?: boolean;
  labels?: {
    form?: string;
    input?: string;
    attach?: string;
    model?: string;
    remove?: string;
    send?: string;
    platforms?: string;
    files?: string;
  };
  onSubmit?: (submission: ComposerSubmit) => void;
  className?: string;
}

const DEFAULT_PROMPTS = [
  "A habit tracker with streaks, gentle reminders and a weekly recap...",
  "A booking app for a small yoga studio, with class passes and a waitlist...",
  "A shared grocery list that sorts itself by supermarket aisle...",
  "A dashboard for my store's daily sales, refunds and best sellers...",
];

const DEFAULT_PLATFORMS: ComposerPlatform[] = [
  { label: "Mobile app", icon: "phone" },
  { label: "Web app", icon: "window" },
  { label: "Dashboard", icon: "bars" },
  { label: "Game", icon: "game" },
];

const DEFAULT_STEPS = [
  "Reading your idea",
  "Sketching the screens",
  "Writing components",
  "Wiring data and sign-in",
  "Polishing the details",
];

const ACCENTS: Record<ComposerAccent, { a1: string; a2: string; a3: string; glow: string; ink: string }> = {
  app: {
    a1: "color-mix(in oklab, var(--primary) 32%, white)",
    a2: "var(--primary)",
    a3: "var(--accent)",
    glow: "color-mix(in oklab, var(--primary) 42%, transparent)",
    ink: "var(--primary-foreground)",
  },
  ice: {
    a1: "#e8f6ff",
    a2: "#a9dcff",
    a3: "#5fb2f2",
    glow: "rgba(95, 178, 242, 0.42)",
    ink: "#06233a",
  },
  ember: {
    a1: "#fcc8a6",
    a2: "#f49d70",
    a3: "#e07a45",
    glow: "rgba(224, 122, 69, 0.42)",
    ink: "#3a1606",
  },
  lime: {
    a1: "#efffc4",
    a2: "#c4f26a",
    a3: "#8fcf2e",
    glow: "rgba(143, 207, 46, 0.38)",
    ink: "#1c2a05",
  },
};

const ICONS: Record<string, string> = {
  spark: "...#.../...#.../..###../#######/..###../...#.../...#...",
  eye: "......./..###../.#...#./#..#..#/.#...#./..###../.......",
  code: ".##.##./.#...#./#.....#/#.....#/#.....#/.#...#./.##.##.",
  chat: "#######/#.....#/#.#.#.#/#.....#/#######/.##..../.#.....",
  phone: ".#####./.#...#./.#...#./.#...#./.#####./.##.##./.#####.",
  rocket: "...#.../..###../..#.#../..###../.#####./#.###.#/..#.#..",
  window: "#######/#.#.#.#/#######/#.....#/#.....#/#.....#/#######",
  bars: "......#/....#.#/....#.#/..#.#.#/..#.#.#/#.#.#.#/#######",
  game: "...#.../...#.../..###../.#####./#######/#.#.#.#/#######",
  bolt: "....##./...##../..##.../.######/...##../..##.../.##....",
  check: "......./......#/.....#./#...#../.#.#.../..#..../.......",
  arrow: "...#.../..###../.#.#.#./#..#..#/...#.../...#.../...#...",
  clip: "..###../.#...#./.#.#.#./.#.#.#./.#.#.#./.#...#./..###..",
};

// #region app-name
const FILLER = new Set([
  "a",
  "an",
  "the",
  "app",
  "application",
  "for",
  "that",
  "with",
  "build",
  "make",
  "me",
  "my",
  "i",
  "want",
  "need",
  "please",
  "to",
  "of",
  "and",
  "simple",
  "small",
  "new",
  "create",
  "which",
  "where",
  "who",
  "lets",
  "let",
]);

/** Names the "built" app from its prompt: the first two meaningful words, capitalised. */
export function appNameFrom(prompt: string) {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !FILLER.has(w));
  if (!words.length) return "Untitled";
  return words
    .slice(0, 2)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
// #endregion app-name

const useIsoLayoutEffect = typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect;

const COMPOSER_SPRING = {
  type: "spring",
  stiffness: 420,
  damping: 34,
} as const;

const INSTANT_TRANSITION = { duration: 0 } as const;

export interface ComposerExpansionState {
  phase: "idle" | "building" | "done";
  streaming: boolean;
  hasContent: boolean;
  /** Keep the composer open at all times (Lobby / home screen). */
  alwaysExpanded?: boolean;
  menuOpen: boolean;
  slashOpen: boolean;
  childPopupOpen: boolean;
  justSubmitted: boolean;
  draggingFiles: boolean;
  disabled: boolean;
  hovered: boolean;
  focused: boolean;
  touchOpen: boolean;
  focusWithinKeyboard: boolean;
}

export function shouldExpandComposer(state: ComposerExpansionState): boolean {
  return (
    Boolean(state.alwaysExpanded) ||
    state.phase !== "idle" ||
    state.streaming ||
    state.hasContent ||
    state.menuOpen ||
    state.slashOpen ||
    state.childPopupOpen ||
    state.justSubmitted ||
    state.draggingFiles ||
    (!state.disabled &&
      (state.hovered || state.focused || state.touchOpen || state.focusWithinKeyboard))
  );
}

function useReducedMotion() {
  const [reduced, setReduced] = React.useState(false);
  useIsoLayoutEffect(() => {
    if (typeof matchMedia !== "function") return;
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

function useCompactViewport() {
  const [compact, setCompact] = React.useState(
    () => typeof window !== "undefined" && window.innerWidth <= 760,
  );
  useIsoLayoutEffect(() => {
    if (typeof matchMedia !== "function") return;
    const mq = matchMedia("(max-width: 760px)");
    const on = () => setCompact(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return compact;
}

function useInert<T extends HTMLElement>(ref: React.RefObject<T | null>, inert: boolean) {
  useIsoLayoutEffect(() => {
    const el = ref.current as (T & { inert?: boolean }) | null;
    if (!el) return;
    el.inert = inert;
  }, [ref, inert]);
}

/**
 * Follows the document's `dark` class so the glass material re-calibrates its
 * tone, rim and fill with the app theme (including "system", which the settings
 * store resolves onto <html>).
 */
function useDocumentDark() {
  const read = () =>
    typeof document !== "undefined" && document.documentElement.classList.contains("dark");
  const [dark, setDark] = React.useState(read);
  React.useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const sync = () => setDark(root.classList.contains("dark"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

function PixelIcon({ name }: { name: string }) {
  const rows = (ICONS[name] || ICONS.spark).split("/");
  const cells: number[][] = [];
  rows.forEach((r, y) => {
    for (let x = 0; x < r.length; x++) if (r[x] === "#") cells.push([x, y]);
  });
  return (
    <svg className="ppc-icon" viewBox="0 0 7 7" aria-hidden="true" focusable="false">
      {cells.map(([x, y], i) => (
        <rect key={i} x={x + 0.08} y={y + 0.08} width={0.84} height={0.84} rx={0.12} />
      ))}
    </svg>
  );
}

export default function PromptComposer({
  prompts = DEFAULT_PROMPTS,
  placeholder = "Ask anything...",
  platforms = DEFAULT_PLATFORMS,
  showPlatforms = false,
  models = [],
  alwaysExpanded = false,
  modelId,
  onModelChange,
  modelNotes,
  buildSteps = DEFAULT_STEPS,
  simulate = false,
  hint = false,
  hintText,
  accent = "app",
  attachments = [],
  attachPending = false,
  onAttach,
  hideAttach = false,
  onRemoveAttachment,
  focusSignal = 0,
  value,
  onChange,
  slashCommands = SLASH_BUILTINS,
  streaming = false,
  onStop,
  stopLabel,
  leadingActions,
  trailingActions,
  modelLeading,
  stageOverlay,
  reserveExpandedHeight = false,
  disabled = false,
  labels,
  onSubmit,
  className,
}: PromptComposerProps) {
  const reduced = useReducedMotion();
  const compactViewport = useCompactViewport();
  const dark = useDocumentDark();
  const uid = React.useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const tone = ACCENTS[accent] || ACCENTS.app;

  const stageRef = React.useRef(null as HTMLDivElement | null);
  const cardRef = React.useRef(null as HTMLFormElement | null);
  const inputRef = React.useRef(null as HTMLTextAreaElement | null);
  const fileRef = React.useRef(null as HTMLInputElement | null);
  const leadingExtraRef = React.useRef(null as HTMLDivElement | null);
  const startExtraRef = React.useRef(null as HTMLDivElement | null);
  const endExtraRef = React.useRef(null as HTMLDivElement | null);
  const sendJellyRef = useJellyStretch<HTMLButtonElement>();
  const prevHeight = React.useRef(0);
  const buildTimers = React.useRef<number[]>([]);
  const submitHoldTimer = React.useRef<number | null>(null);
  const lastPointerTypeRef = React.useRef<string>("mouse");

  const [internalPrompt, setInternalPrompt] = React.useState("");
  const prompt = value ?? internalPrompt;
  const updatePrompt = React.useCallback(
    (next: string) => {
      if (value === undefined) setInternalPrompt(next);
      onChange?.(next);
    },
    [value, onChange],
  );
  const [platform, setPlatform] = React.useState(0);
  const [internalModelId, setInternalModelId] = React.useState(models[0]?.id ?? "");
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [phase, setPhase] = React.useState("idle" as "idle" | "building" | "done");
  const [step, setStep] = React.useState(0);
  const [built, setBuilt] = React.useState({ name: "", platform: "", prompt: "" });
  const [typed, setTyped] = React.useState("");
  const [focused, setFocused] = React.useState(false);
  const [hovered, setHovered] = React.useState(false);
  const [touchOpen, setTouchOpen] = React.useState(false);
  const [focusWithinKeyboard, setFocusWithinKeyboard] = React.useState(false);
  const [childPopupOpen, setChildPopupOpen] = React.useState(false);
  const [justSubmitted, setJustSubmitted] = React.useState(false);
  const [draggingFiles, setDraggingFiles] = React.useState(false);
  const [nudge, setNudge] = React.useState(false);

  const slashMatch = React.useMemo(() => /^\/([^\s/]*)$/.exec(prompt), [prompt]);
  const slashQuery = slashMatch?.[1] ?? null;
  const slashItems = React.useMemo(
    () => (slashQuery === null ? [] : filterSlashCommands(slashCommands, slashQuery)),
    [slashCommands, slashQuery],
  );
  const [slashIndex, setSlashIndex] = React.useState(0);
  const [slashDismissed, setSlashDismissed] = React.useState(false);
  React.useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);
  React.useEffect(() => {
    if (slashQuery === null) setSlashDismissed(false);
  }, [slashQuery]);
  const slashOpen = !disabled && slashQuery !== null && !slashDismissed && slashItems.length > 0;
  const slashFa =
    typeof document !== "undefined" && document.documentElement.lang?.startsWith("fa");
  const pickSlash = React.useCallback(
    (cmd: SlashCommand) => {
      updatePrompt(cmd.template);
      setSlashDismissed(true);
      window.requestAnimationFrame(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      });
    },
    [updatePrompt],
  );

  const selectedModelId = modelId ?? internalModelId;
  const selectedIndex = Math.max(
    0,
    models.findIndex((model) => model.id === selectedModelId),
  );
  const selectedModel = models[selectedIndex];
  const note = (i: number) =>
    (modelNotes && modelNotes[i]) ||
    models[i]?.note ||
    (i === 0 ? "Fastest drafts" : i === models.length - 1 ? "Most careful" : "Balanced");

  // Keep the internal selection valid as real model rows load or change.
  React.useEffect(() => {
    if (models.length === 0) {
      if (internalModelId) setInternalModelId("");
      return;
    }
    if (models.some((model) => model.id === selectedModelId)) return;
    const first = models[0].id;
    if (modelId === undefined) setInternalModelId(first);
    onModelChange?.(first);
  }, [models, modelId, selectedModelId, internalModelId, onModelChange]);

  React.useEffect(() => {
    if (focusSignal > 0 && phase === "idle") inputRef.current?.focus({ preventScroll: true });
  }, [focusSignal, phase]);

  // Track open state of any inner MorphMenu / popover trigger rendered inside `.ppc-card`
  // (e.g. SkillPicker, IntelligencePicker, Model selector) so moving the pointer
  // into a portaled menu never collapses the composer underneath it.
  React.useEffect(() => {
    const card = cardRef.current;
    if (!card || typeof MutationObserver === "undefined") return;
    const sync = () => {
      setChildPopupOpen(
        Boolean(card.querySelector('[aria-expanded="true"], [data-state="open"]')),
      );
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(card, {
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-expanded", "data-state"],
    });
    return () => observer.disconnect();
  }, [phase]);

  // Dismiss touch-triggered expansion when tapping outside the composer & portaled menus.
  React.useEffect(() => {
    if (!touchOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target) return;
      if (stageRef.current?.contains(target)) return;
      if (
        target.closest(
          '[data-morph-menu], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]',
        )
      ) {
        return;
      }
      setTouchOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [touchOpen]);

  React.useEffect(() => {
    return () => {
      if (submitHoldTimer.current !== null) window.clearTimeout(submitHoldTimer.current);
    };
  }, []);

  const hasContent = prompt.length > 0 || attachments.length > 0 || attachPending;
  const expanded = shouldExpandComposer({
    alwaysExpanded,
    phase,
    streaming,
    hasContent,
    menuOpen,
    slashOpen,
    childPopupOpen,
    justSubmitted,
    draggingFiles,
    disabled,
    hovered,
    focused,
    touchOpen,
    focusWithinKeyboard,
  });

  useInert(leadingExtraRef, !expanded);
  useInert(startExtraRef, !expanded);
  useInert(endExtraRef, !expanded);

  /*
   * Compact auto-grow: single 24px line in the collapsed pill; when expanded,
   * grows with the content up to 200px, then scrolls internally.
   */
  useIsoLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    if (!expanded) {
      el.style.height = "24px";
      el.style.overflowY = "hidden";
      return;
    }
    el.style.height = "auto";
    const next = Math.min(el.scrollHeight, 200);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > 200 ? "auto" : "hidden";
  }, [prompt, phase, disabled, expanded]);

  const chooseModel = (index: number) => {
    const model = models[index];
    if (!model) return;
    if (modelId === undefined) setInternalModelId(model.id);
    onModelChange?.(model.id);
    setMenuOpen(false);
  };

  const submit = (e?: { preventDefault: () => void }) => {
    if (e) e.preventDefault();
    if (streaming) return;
    const text = prompt.trim();
    if (!text || !selectedModel || disabled) {
      setNudge(true);
      window.setTimeout(() => setNudge(false), 500);
      inputRef.current?.focus();
      return;
    }
    if (submitHoldTimer.current !== null) window.clearTimeout(submitHoldTimer.current);
    setJustSubmitted(true);
    submitHoldTimer.current = window.setTimeout(() => {
      submitHoldTimer.current = null;
      setJustSubmitted(false);
    }, 950);
    onSubmit?.({
      prompt: text,
      modelId: selectedModel.id,
      platform: showPlatforms ? (platforms[platform]?.label ?? "") : "",
      files: attachments.map((file) => file.name),
    });
    if (!simulate) {
      updatePrompt("");
      return;
    }
    if (cardRef.current) prevHeight.current = cardRef.current.offsetHeight;
    setBuilt({
      name: appNameFrom(text),
      platform: platforms[platform]?.label || "App",
      prompt: text,
    });
    setStep(0);
    setPhase("building");
  };

  const clearBuildTimers = React.useCallback(() => {
    for (const id of buildTimers.current) window.clearTimeout(id);
    buildTimers.current = [];
  }, []);

  const reset = (keep: boolean) => {
    clearBuildTimers();
    if (cardRef.current) prevHeight.current = cardRef.current.offsetHeight;
    if (!keep) {
      updatePrompt("");
    }
    setPhase("idle");
    window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 30);
  };

  // the build log: one step at a time, then the preview
  React.useEffect(() => {
    if (phase !== "building") return;
    clearBuildTimers();
    const stepMs = (reduced ? 0.35 : 0.72) * 1000;
    buildSteps.forEach((_, i) => {
      const id = window.setTimeout(() => setStep(i + 1), (i + 1) * stepMs);
      buildTimers.current.push(id);
    });
    const doneId = window.setTimeout(() => {
      if (cardRef.current) prevHeight.current = cardRef.current.offsetHeight;
      setPhase("done");
    }, buildSteps.length * stepMs + 450);
    buildTimers.current.push(doneId);
    return clearBuildTimers;
  }, [phase, reduced, buildSteps, clearBuildTimers]);

  // the card morphs between its three bodies instead of jumping
  useIsoLayoutEffect(() => {
    const card = cardRef.current;
    if (!card || !prevHeight.current) return;
    const from = prevHeight.current;
    prevHeight.current = 0;
    if (reduced || typeof card.animate !== "function") return;
    const to = card.offsetHeight;
    const anims: Animation[] = [];
    anims.push(
      card.animate(
        [{ height: `${from}px` }, { height: `${to}px` }],
        { duration: 600, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
      ),
    );
    const kids = card.querySelectorAll<HTMLElement>(".ppc-enter");
    kids.forEach((kid, idx) => {
      anims.push(
        kid.animate(
          [
            { opacity: 0, transform: "translateY(12px)", filter: "blur(6px)" },
            { opacity: 1, transform: "translateY(0px)", filter: "blur(0px)" },
          ],
          {
            duration: 550,
            delay: idx * 50,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            fill: "backwards",
          },
        ),
      );
    });
    return () => {
      for (const anim of anims) anim.cancel();
    };
  }, [phase, reduced]);

  // the placeholder types the example prompts out
  const promptKey = prompts.join("|");
  React.useEffect(() => {
    if (!prompts.length) return;
    if (reduced) {
      setTyped(prompts[0]);
      return;
    }
    let i = 0;
    let n = 0;
    let back = false;
    let id = 0;
    const tick = () => {
      const full = prompts[i % prompts.length];
      if (!back) {
        n++;
        setTyped(full.slice(0, n));
        if (n >= full.length) {
          back = true;
          id = window.setTimeout(tick, 2200);
          return;
        }
        id = window.setTimeout(tick, 26 + Math.random() * 40);
      } else {
        n = Math.max(0, n - 3);
        setTyped(full.slice(0, n));
        if (n === 0) {
          back = false;
          i++;
          id = window.setTimeout(tick, 380);
          return;
        }
        id = window.setTimeout(tick, 14);
      }
    };
    id = window.setTimeout(tick, 900);
    return () => window.clearTimeout(id);
  }, [promptKey, reduced]);

  // the glass refracts the page behind it; no extra sheen layer

  const handleFiles = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (files.length) void onAttach?.(files);
  };

  const empty = !prompt;
  const canSend = !disabled && !!selectedModel && prompt.trim().length > 0;
  const ready = canSend || streaming;
  const ids = { input: uid + "-input" };
  const style = {
    "--ppc-a1": tone.a1,
    "--ppc-a2": tone.a2,
    "--ppc-a3": tone.a3,
    "--ppc-glow": tone.glow,
    "--ppc-ink": tone.ink,
  } as React.CSSProperties;

  const fa = typeof document !== "undefined" && document.documentElement.lang.startsWith("fa");
  const freeLabel = fa ? "رایگان" : "Free";
  const paidLabel = fa ? "پولی" : "Paid";
  const routerLabel = fa ? "روتر" : "Router";

  const chooseModelRef = React.useRef(chooseModel);
  chooseModelRef.current = chooseModel;

  const modelItems = React.useMemo<MorphMenuItem[]>(() => {
    const routersCount = models.filter((m) => m.isRouter).length;
    const freeModelsCount = models.filter((m) => !m.isRouter && m.tier === "free").length;
    const paidModelsCount = models.filter((m) => !m.isRouter && m.tier === "paid").length;
    const showTierSections =
      routersCount > 0 || (paidModelsCount > 0 && (freeModelsCount > 0 || models.some((m) => m.userAdded)));

    let firstRouterSeen = false;
    let firstFreeSeen = false;
    let firstPaidSeen = false;
    return models.map((m, i) => {
      const providerNote = (modelNotes && modelNotes[i]) ?? m.note ?? "";
      let sectionHeader: React.ReactNode = undefined;
      if (showTierSections) {
        if (m.isRouter && !firstRouterSeen) {
          firstRouterSeen = true;
          sectionHeader = (
            <span className="inline-flex items-center gap-1.5 text-[var(--primary)]">
              <Route className="size-3" aria-hidden="true" />
              {fa ? `روترها (${routersCount})` : `Routers (${routersCount})`}
            </span>
          );
        } else if (!m.isRouter && m.tier === "free" && !firstFreeSeen) {
          firstFreeSeen = true;
          sectionHeader = (
            <span className="inline-flex items-center gap-1.5 text-[var(--success)]">
              <span className="size-1.5 rounded-full bg-[var(--success)]" />
              {fa ? `مدل‌های رایگان (${freeModelsCount})` : `Free models (${freeModelsCount})`}
            </span>
          );
        } else if (!m.isRouter && m.tier === "paid" && !firstPaidSeen) {
          firstPaidSeen = true;
          sectionHeader = (
            <span className="inline-flex items-center gap-1.5 text-[var(--warning)]">
              <Coins className="size-3" aria-hidden="true" />
              {fa ? `مدل‌های پولی (${paidModelsCount})` : `Paid models (${paidModelsCount})`}
            </span>
          );
        }
      }

      const showUserBadge = !m.isRouter && m.userAdded && (m.tier === "free" || m.tier === "paid");
      const metaNode: React.ReactNode = m.isRouter ? (
        <span className="inline-flex items-center gap-1.5">
          {providerNote ? <span className="truncate opacity-80">{providerNote}</span> : null}
          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[color-mix(in_oklab,var(--primary)_40%,transparent)] bg-[var(--primary-soft)] px-1.5 py-[1px] text-[9.5px] font-semibold leading-tight text-[var(--primary)]">
            <Route className="size-2.5" aria-hidden="true" />
            {routerLabel}
          </span>
        </span>
      ) : showUserBadge ? (
        <span className="inline-flex items-center gap-1.5">
          {providerNote ? <span className="truncate opacity-80">{providerNote}</span> : null}
          {m.tier === "free" ? (
            <span className="inline-flex shrink-0 items-center rounded-full border border-[color-mix(in_oklab,var(--success)_38%,transparent)] bg-[var(--success-soft)] px-1.5 py-[1px] text-[9.5px] font-semibold leading-tight text-[var(--success)]">
              {freeLabel}
            </span>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[color-mix(in_oklab,var(--warning)_40%,transparent)] bg-[var(--warning-soft)] px-1.5 py-[1px] text-[9.5px] font-semibold leading-tight text-[var(--warning)]">
              <Coins className="size-2.5" aria-hidden="true" />
              {paidLabel}
            </span>
          )}
        </span>
      ) : (
        providerNote
      );

      return {
        id: m.id,
        label: m.label,
        icon: m.isRouter ? (
          <Route className="size-3.5 text-[var(--primary)]" aria-hidden="true" />
        ) : m.isNativeBrand ? (
          <OpenHarnexModelIcon size={16} variant="mark" />
        ) : undefined,
        meta: metaNode,
        sectionHeader,
        checked: selectedIndex === i,
        disabled: m.disabled,
        searchText: [
          m.label,
          providerNote,
          m.note,
          m.isRouter ? `router ${routerLabel}` : "",
          m.tier === "free" ? `free ${freeLabel}` : m.tier === "paid" ? `paid ${paidLabel}` : "",
        ]
          .filter(Boolean)
          .join(" "),
        onSelect: () => {
          if (!m.disabled) chooseModelRef.current(i);
        },
      };
    });
  }, [models, modelNotes, selectedIndex, fa, freeLabel, paidLabel, routerLabel]);

  // Long model lists: top 15 (routers, native, free first: the list is
  // already ordered that way) + instant search over the rest.
  const modelSearch = React.useMemo(
    () => ({
      placeholder: fa ? "جستجوی مدل…" : "Search models…",
      emptyLabel: fa ? "مدلی پیدا نشد" : "No models found",
      initialCount: 15,
      maxResults: 60,
      moreLabel: (hidden: number) =>
        fa ? `نمایش مدل‌های بیشتر (${hidden} مدل دیگر)` : `Show more (${hidden} more)`,
      refineLabel: (shown: number, total: number) =>
        fa
          ? `${shown} از ${total} نتیجه نمایش داده شد؛ جستجو را دقیق‌تر کنید`
          : `Showing ${shown} of ${total}. Refine your search`,
    }),
    [fa],
  );

  const springTransition = reduced ? INSTANT_TRANSITION : COMPOSER_SPRING;
  const stageRadius = expanded ? (compactViewport ? 20 : 22) : 24;

  return (
    <div
      className={"ppc-root" + (className ? " " + className : "")}
      data-expanded={expanded ? "true" : "false"}
      data-reserve-height={reserveExpandedHeight && phase === "idle" ? "true" : "false"}
      style={style}
    >
      <style>{PPC_CSS}</style>
      <LayoutGroup id={"ppc-" + uid}>
        <motion.div
          ref={stageRef}
          className="ppc-stage"
          data-expanded={expanded ? "true" : "false"}
          layout
          transition={springTransition}
          style={{ borderRadius: stageRadius }}
          onPointerEnter={(e) => {
            void preloadChatSurfaces();
            if (!disabled && e.pointerType === "mouse") setHovered(true);
          }}
          onPointerLeave={(e) => {
            if (e.pointerType === "mouse") setHovered(false);
          }}
          onPointerDown={(e) => {
            lastPointerTypeRef.current = e.pointerType || "mouse";
          }}
          onDragEnter={() => {
            if (!disabled) setDraggingFiles(true);
          }}
          onDragOver={(e) => {
            if (!disabled && e.dataTransfer?.types?.includes("Files")) {
              e.preventDefault();
              setDraggingFiles(true);
            }
          }}
          onDragLeave={(e) => {
            const next = e.relatedTarget as Node | null;
            if (!next || !stageRef.current?.contains(next)) {
              setDraggingFiles(false);
            }
          }}
          onDrop={(e) => {
            setDraggingFiles(false);
            if (disabled) return;
            const dropped = Array.from(e.dataTransfer?.files || []);
            if (dropped.length > 0) {
              e.preventDefault();
              void onAttach?.(dropped);
            }
          }}
        >
          {stageOverlay ? (
            <motion.div
              className="ppc-stage-overlay"
              layout="position"
              transition={springTransition}
            >
              {stageOverlay}
            </motion.div>
          ) : null}
          <LiquidGlass
            className="ppc-glass absolute inset-0 z-0 pointer-events-none"
            style={{ borderRadius: stageRadius }}
            aria-hidden="true"
            material="clear"
            appearance={dark ? "dark" : "light"}
            refraction={32}
            bezel={32}
            blur={2}
            saturation={1.4}
            brightness={1.05}
            dispersion={0}
            fallbackBlur={10}
            mode="auto"
            interactive={false}
            motion="full"
            fluid={false}
          />
          <form
            ref={cardRef}
            className="ppc-card"
            data-phase={phase}
            data-expanded={expanded ? "true" : "false"}
            data-has-files={attachments.length > 0 ? "true" : "false"}
            data-nudge={nudge ? "true" : "false"}
            onSubmit={submit}
            aria-label={labels?.form ?? "Prompt"}
            onFocusCapture={(e) => {
              const target = e.target as HTMLElement | null;
              if (target && target !== inputRef.current && target.matches?.(":focus-visible")) {
                setFocusWithinKeyboard(true);
              }
            }}
            onBlurCapture={(e) => {
              const next = e.relatedTarget as Node | null;
              if (!next || !cardRef.current?.contains(next)) {
                setFocusWithinKeyboard(false);
              }
            }}
            onClickCapture={() => {
              if (!disabled && lastPointerTypeRef.current !== "mouse") {
                setTouchOpen(true);
              }
            }}
            onClick={(e) => {
              if (disabled || phase !== "idle") return;
              const target = e.target as HTMLElement | null;
              if (!target) return;
              if (
                target.closest(
                  'button:not(:disabled), input, textarea, a, [role="menu"], [role="listbox"], [data-morph-trigger]',
                )
              ) {
                return;
              }
              if (!expanded) setTouchOpen(true);
              inputRef.current?.focus();
            }}
          >
            {phase === "idle" && (
              <>
                <motion.div
                  className="ppc-field ppc-enter"
                  layout="position"
                  transition={springTransition}
                  onClick={() => {
                    if (!disabled) inputRef.current?.focus();
                  }}
                >
                  <AnimatePresence>
                    {slashOpen && (
                      <motion.div
                        key="ppc-slash"
                        className="ppc-slash"
                        role="listbox"
                        aria-label="Slash commands"
                        style={{ transformOrigin: "bottom left" }}
                        initial={reduced ? { opacity: 0 } : { opacity: 0, scaleX: 0.56, scaleY: 0.24 }}
                        animate={
                          reduced
                            ? { opacity: 1 }
                            : {
                                opacity: 1,
                                scaleX: 1,
                                scaleY: 1,
                                transition: {
                                  scaleX: { duration: 0.3, ease: SORT_OPEN_EASE },
                                  scaleY: { duration: 0.21, ease: SORT_OPEN_EASE },
                                  opacity: { duration: 0.065, ease: "easeOut" },
                                },
                              }
                        }
                        exit={
                          reduced
                            ? { opacity: 0 }
                            : {
                                opacity: 0,
                                scaleX: 0.56,
                                scaleY: 0.24,
                                transition: {
                                  scaleX: { duration: 0.18, ease: SORT_CLOSE_EASE },
                                  scaleY: { duration: 0.155, delay: 0.02, ease: SORT_CLOSE_EASE },
                                  opacity: { duration: 0.065, delay: 0.115, ease: "easeOut" },
                                },
                              }
                        }
                      >
                        {slashItems.slice(0, 8).map((cmd, i) => (
                          <button
                            key={(cmd.custom ? "custom:" : "") + cmd.name}
                            type="button"
                            role="option"
                            aria-selected={i === slashIndex}
                            className="ppc-slash-item"
                            onMouseEnter={() => setSlashIndex(i)}
                            onClick={() => pickSlash(cmd)}
                          >
                            <span className="ppc-slash-name" dir="auto">/{cmd.name}</span>
                            <span className="ppc-slash-desc" dir="auto">
                              {slashFa ? cmd.description.fa : cmd.description.en}
                            </span>
                            {cmd.custom && <span className="ppc-slash-badge">custom</span>}
                          </button>
                        ))}
                      </motion.div>
                    )}
                  </AnimatePresence>
                  <label htmlFor={ids.input} className="ppc-sr">
                    {labels?.input ?? "Describe what you want to explore"}
                  </label>
                  <textarea
                    ref={inputRef}
                    id={ids.input}
                    className="ppc-input"
                    rows={1}
                    dir="auto"
                    maxLength={32_000}
                    value={prompt}
                    disabled={disabled}
                    onChange={(e) => updatePrompt(e.target.value)}
                    onPointerEnter={() => void preloadChatSurfaces()}
                    onFocus={() => {
                      setFocused(true);
                      void preloadChatSurfaces();
                    }}
                    onBlur={() => setFocused(false)}
                    onKeyDown={(e) => {
                      if (slashOpen) {
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          setSlashIndex((i) => (i + 1) % slashItems.length);
                          return;
                        }
                        if (e.key === "ArrowUp") {
                          e.preventDefault();
                          setSlashIndex((i) => (i - 1 + slashItems.length) % slashItems.length);
                          return;
                        }
                        if (e.key === "Enter" || e.key === "Tab") {
                          e.preventDefault();
                          const cmd = slashItems[Math.min(slashIndex, slashItems.length - 1)];
                          if (cmd) pickSlash(cmd);
                          return;
                        }
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setSlashDismissed(true);
                          return;
                        }
                      }
                      if (e.key === "Escape" && !prompt) {
                        e.preventDefault();
                        setTouchOpen(false);
                        setFocusWithinKeyboard(false);
                        inputRef.current?.blur();
                        return;
                      }
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) submit(e);
                    }}
                  />
                  {empty && (
                    <span className="ppc-ph" aria-hidden="true" dir="auto">
                      {focused || prompts.length === 0 ? placeholder : typed}
                      {!focused && prompts.length > 0 && <i className="ppc-caret" />}
                    </span>
                  )}
                </motion.div>

                {attachments.length > 0 && (
                  <motion.ul
                    className="ppc-files ppc-enter"
                    aria-label={labels?.files ?? "Attached files"}
                    layout="position"
                    transition={springTransition}
                  >
                    {attachments.map((file) => (
                      <li key={file.id} className="ppc-file">
                        <PixelIcon name="clip" />
                        <span title={file.name}>{file.name}</span>
                        <button
                          type="button"
                          aria-label={(labels?.remove ?? "Remove") + " " + file.name}
                          onClick={() => onRemoveAttachment?.(file.id)}
                        >
                          ×
                        </button>
                      </li>
                    ))}
                  </motion.ul>
                )}

                <div className="ppc-left ppc-enter" data-expanded={expanded ? "true" : "false"}>
                  {leadingActions ? (
                    <motion.div
                      ref={leadingExtraRef}
                      className="ppc-extra ppc-extra-leading"
                      data-expanded={expanded ? "true" : "false"}
                      aria-hidden={!expanded || undefined}
                      layout="position"
                      transition={springTransition}
                    >
                      <motion.div
                        className="ppc-extra-inner"
                        initial={false}
                        animate={
                          expanded
                            ? {
                                opacity: 1,
                                filter: "blur(0px)",
                                transitionEnd: { filter: "none" },
                              }
                            : { opacity: 0, filter: "blur(4px)" }
                        }
                        transition={
                          reduced
                            ? INSTANT_TRANSITION
                            : expanded
                              ? { duration: 0.34, delay: 0.06, ease: [0.22, 1, 0.36, 1] }
                              : { duration: 0.11, ease: [0.4, 0, 1, 1] }
                        }
                      >
                        {leadingActions}
                      </motion.div>
                    </motion.div>
                  ) : null}

                  {hideAttach ? null : (
                    <motion.div
                      className="ppc-attach-motion"
                      layout="position"
                      transition={springTransition}
                    >
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <GlassButton
                            variant="icon"
                            aria-label={labels?.attach ?? "Attach files"}
                            aria-busy={attachPending || undefined}
                            onClick={() => {
                              if (lastPointerTypeRef.current !== "mouse") setTouchOpen(true);
                              fileRef.current?.click();
                            }}
                          >
                            {attachPending ? (
                              <Loader2 size={14} strokeWidth={1.75} className="ppc-spin" aria-hidden="true" />
                            ) : (
                              <Paperclip size={14} strokeWidth={1.75} aria-hidden="true" />
                            )}
                          </GlassButton>
                        </TooltipTrigger>
                        <TooltipContent>{labels?.attach ?? "Attach files"}</TooltipContent>
                      </Tooltip>
                      <input
                        ref={fileRef}
                        type="file"
                        multiple
                        accept="image/*,video/*,application/pdf,text/*,.md,.json,.csv,.yaml,.yml,.ts,.tsx,.js,.jsx,.py,.css,.html,.sql,.log"
                        className="ppc-sr"
                        tabIndex={-1}
                        onChange={handleFiles}
                      />
                    </motion.div>
                  )}

                  {trailingActions || showPlatforms ? (
                    <motion.div
                      ref={startExtraRef}
                      className="ppc-extra ppc-extra-start"
                      data-expanded={expanded ? "true" : "false"}
                      aria-hidden={!expanded || undefined}
                      layout="position"
                      transition={springTransition}
                    >
                      <motion.div
                        className="ppc-extra-inner"
                        initial={false}
                        animate={
                          expanded
                            ? {
                                opacity: 1,
                                filter: "blur(0px)",
                                transitionEnd: { filter: "none" },
                              }
                            : { opacity: 0, filter: "blur(4px)" }
                        }
                        transition={
                          reduced
                            ? INSTANT_TRANSITION
                            : expanded
                              ? { duration: 0.35, delay: 0.08, ease: [0.22, 1, 0.36, 1] }
                              : { duration: 0.11, ease: [0.4, 0, 1, 1] }
                        }
                      >
                        {trailingActions ? (
                          <>
                            {hideAttach ? null : <span className="ppc-sep" aria-hidden="true" />}
                            {trailingActions}
                          </>
                        ) : null}

                        {showPlatforms && (
                          <div className="ppc-chips" role="radiogroup" aria-label={labels?.platforms ?? "What are you building?"}>
                            {platforms.map((p, i) => (
                              <button
                                key={p.label}
                                type="button"
                                role="radio"
                                aria-checked={platform === i}
                                className="ppc-chip"
                                onClick={() => setPlatform(i)}
                              >
                                <PixelIcon name={p.icon} />
                                <span>{p.label}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </motion.div>
                    </motion.div>
                  ) : null}
                </div>

                <div className="ppc-right ppc-enter" data-expanded={expanded ? "true" : "false"}>
                  <motion.div
                    ref={endExtraRef}
                    className="ppc-extra ppc-extra-end"
                    data-expanded={expanded ? "true" : "false"}
                    aria-hidden={!expanded || undefined}
                    layout="position"
                    transition={springTransition}
                  >
                    <motion.div
                      className="ppc-extra-inner"
                      initial={false}
                      animate={
                        expanded
                          ? {
                              opacity: 1,
                              filter: "blur(0px)",
                              transitionEnd: { filter: "none" },
                            }
                          : { opacity: 0, filter: "blur(4px)" }
                      }
                      transition={
                        reduced
                          ? INSTANT_TRANSITION
                          : expanded
                            ? { duration: 0.35, delay: 0.11, ease: [0.22, 1, 0.36, 1] }
                            : { duration: 0.11, ease: [0.4, 0, 1, 1] }
                      }
                    >
                      {modelLeading}
                      <div className="ppc-model-wrap">
                        <MorphMenu
                          open={menuOpen}
                          onOpenChange={setMenuOpen}
                          items={modelItems}
                          search={modelSearch}
                          label={labels?.model ?? "Model"}
                          align="end"
                          width={316}
                          trigger={(props) => (
                            <GlassButton
                              {...props}
                              variant="pill"
                              wrapClassName="ppc-model"
                              aria-label={labels?.model ?? "Model"}
                              disabled={models.length === 0}
                            >
                              {selectedModel?.isRouter ? (
                                <Route size={14} strokeWidth={1.75} className="ppc-pill-ic" aria-hidden="true" />
                              ) : selectedModel?.isNativeBrand ? (
                                <OpenHarnexModelIcon size={15} variant="mark" className="ppc-pill-ic" />
                              ) : (
                                <Cpu size={14} strokeWidth={1.75} className="ppc-pill-ic" aria-hidden="true" />
                              )}
                              <span className="ppc-model-name" dir="auto">{selectedModel?.label ?? "—"}</span>
                              {selectedModel?.isRouter ? (
                                <span className="inline-flex shrink-0 items-center rounded-full border border-[color-mix(in_oklab,var(--primary)_40%,transparent)] bg-[var(--primary-soft)] px-1.5 py-[1px] text-[9px] font-semibold leading-tight text-[var(--primary)]">
                                  {routerLabel}
                                </span>
                              ) : selectedModel?.userAdded && selectedModel.tier === "paid" ? (
                                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[color-mix(in_oklab,var(--warning)_40%,transparent)] bg-[var(--warning-soft)] px-1.5 py-[1px] text-[9px] font-semibold leading-tight text-[var(--warning)]">
                                  <Coins className="size-2.5" aria-hidden="true" />
                                  {paidLabel}
                                </span>
                              ) : null}
                              <ChevronDown size={12} strokeWidth={1.8} className="ppc-chev" aria-hidden="true" />
                            </GlassButton>
                          )}
                        />
                      </div>
                    </motion.div>
                  </motion.div>

                  <motion.div
                    className="ppc-send-motion"
                    layout="position"
                    transition={springTransition}
                    onClick={() => {
                      if (!expanded && !disabled) {
                        setTouchOpen(true);
                        inputRef.current?.focus();
                      }
                    }}
                  >
                    <button
                      ref={sendJellyRef}
                      type={streaming ? "button" : "submit"}
                      className="ppc-send"
                      data-mode={streaming ? "stop" : "send"}
                      data-ready={ready ? "true" : "false"}
                      aria-label={streaming ? (stopLabel ?? "Stop generating") : (labels?.send ?? "Send")}
                      disabled={!streaming && !canSend}
                      onClick={streaming ? onStop : undefined}
                    >
                      {streaming ? (
                        <span className="ppc-stop-mark" aria-hidden="true" />
                      ) : (
                        <ArrowUp strokeWidth={2.2} aria-hidden="true" />
                      )}
                    </button>
                  </motion.div>
                </div>
              </>
            )}

        {phase === "building" && (
          <div className="ppc-build" role="status" aria-live="polite">
            <div className="ppc-build-head ppc-enter">
              <span className="ppc-build-title">Building {built.name}</span>
              <span className="ppc-build-pct">{Math.round((step / buildSteps.length) * 100)}%</span>
            </div>
            <div className="ppc-progress ppc-enter" aria-hidden="true">
              <span style={{ transform: "scaleX(" + step / buildSteps.length + ")" }} />
            </div>
            <ol className="ppc-steps">
              {buildSteps.map((s, i) => (
                <li
                  key={s}
                  className="ppc-step ppc-enter"
                  data-state={i < step ? "done" : i === step ? "active" : "todo"}
                >
                  <span className="ppc-step-mark" aria-hidden="true">
                    {i < step ? <PixelIcon name="check" /> : <i />}
                  </span>
                  <span>{s}</span>
                </li>
              ))}
            </ol>
            <div className="ppc-build-foot ppc-enter">
              <button type="button" className="ppc-ghost" onClick={() => reset(true)}>
                Stop
              </button>
            </div>
          </div>
        )}

        {phase === "done" && (
          <div className="ppc-done">
            <div className="ppc-done-copy">
              <span className="ppc-done-kicker ppc-enter">
                <PixelIcon name="check" /> Preview ready
              </span>
              <p className="ppc-done-title ppc-enter">{built.name}</p>
              <p className="ppc-done-prompt ppc-enter">{built.prompt}</p>
              <div className="ppc-done-actions ppc-enter">
                <button type="button" className="ppc-ghost" onClick={() => reset(true)}>
                  Refine prompt
                </button>
                <button type="button" className="ppc-solid" onClick={() => reset(false)}>
                  New app
                </button>
              </div>
            </div>
            <div
              className="ppc-device ppc-enter"
              data-kind={/mobile|phone/i.test(built.platform) ? "phone" : "screen"}
              aria-hidden="true"
            >
              <div className="ppc-device-top">
                <i />
                <span>{built.name}</span>
              </div>
              <div className="ppc-device-hero" />
              <div className="ppc-device-row">
                <i />
                <span />
              </div>
              <div className="ppc-device-row">
                <i />
                <span />
              </div>
              <div className="ppc-device-row">
                <i />
                <span />
              </div>
              <div className="ppc-device-tabs">
                <i />
                <i />
                <i />
              </div>
            </div>
          </div>
        )}
      </form>
        </motion.div>
      </LayoutGroup>
      {hint && (
        <div className="ppc-foot ppc-foot-solo">
          <p className="ppc-hint">
            {hintText ?? (
              <>
                <kbd>Enter</kbd> to send <span aria-hidden="true">/</span> <kbd>Shift</kbd> + <kbd>Enter</kbd>{" "}
                for a new line
              </>
            )}
          </p>
        </div>
      )}
    </div>
  );
}

const PPC_CSS = `
.ppc-root{
  --ppc-fg:var(--foreground);
  --ppc-mute:var(--muted-foreground);
  --ppc-faint:var(--faint);
  --ppc-line:var(--border);
  --ppc-line-strong:var(--border-strong);
  --ppc-surface:var(--surface-2);
  --ppc-hover:color-mix(in oklab,var(--foreground) 7%,transparent);
  /*
   * Match the message column. Kept slightly wider for more presence.
   */
  width:min(920px,100%);
  margin:0 auto;
  display:flex;
  flex-direction:column;
  align-items:center;
  gap:6px;
  color:var(--ppc-fg);
  font-family:inherit;
  -webkit-font-smoothing:antialiased;
  text-align:start;
  line-height:1.5;
  flex-shrink:0;
  pointer-events:none;
  touch-action:pan-y;
  overscroll-behavior:contain;
}
.ppc-root[data-reserve-height="true"]{
  min-height:132px;
  justify-content:center;
}
.ppc-root :where(svg){display:block;max-width:none}
.ppc-root :where(button){font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;-webkit-tap-highlight-color:transparent}
.ppc-root :where(button:disabled){cursor:not-allowed}
.ppc-root :where(p,ul,ol,li){margin:0;padding:0}
.ppc-root :where(ul,ol){list-style:none}
.ppc-root :where(button,textarea):focus-visible{outline:2px solid var(--ring);outline-offset:3px;border-radius:8px}
.ppc-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.ppc-icon{fill:currentColor}
.ppc-spacer{flex:1}

.ppc-stage{
  position:relative;
  width:100%;
  border-radius:22px;
  pointer-events:auto;
}
.ppc-stage[data-expanded="false"]{
  width:min(420px,100%);
  border-radius:24px;
}
.ppc-stage-overlay{
  position:absolute;
  left:26px;
  bottom:calc(100% - 6px);
  width:48px;
  height:32px;
  pointer-events:none;
  z-index:2;
}
.ppc-stage-overlay > .pix-mascot{
  position:relative;
  left:0;
  bottom:auto;
  width:100%;
}
/*
 * Apple Tahoe liquid glass (real refraction via backdrop-filter). It sits
 * behind the form so the lens samples the page (WarpGradient) rather than the
 * card's own paint, which is what makes the refraction real.
 */
.ppc-glass{
  position:absolute;inset:0;z-index:0;pointer-events:none;
  border-radius:inherit;
}
.ppc-card{
  position:relative;
  z-index:1;
  width:100%;
  border-radius:inherit;
  padding:15px 14px 12px;
  background:transparent;
  box-shadow:none;
  transition:box-shadow .35s ease;
}
.ppc-card[data-phase="idle"][data-expanded="true"]{
  display:grid;
  grid-template-columns:minmax(0,1fr) auto;
  grid-template-areas:
    "input input"
    "start end";
  align-items:center;
  column-gap:8px;
  row-gap:0;
}
.ppc-card[data-phase="idle"][data-expanded="true"][data-has-files="true"]{
  grid-template-areas:
    "input input"
    "files files"
    "start end";
}
.ppc-card[data-phase="idle"][data-expanded="false"]{
  display:grid;
  grid-template-columns:auto minmax(0,1fr) auto;
  grid-template-areas:"start input end";
  align-items:center;
  column-gap:8px;
  row-gap:0;
  padding-block:7px;
  padding-inline:8px 7px;
  cursor:text;
}
.ppc-card:focus-within{
  box-shadow:0 0 0 4px color-mix(in oklab,var(--primary) 10%,transparent);
}
/* light theme: the rim alone is too quiet on a white canvas, so add a hairline */
:root:not(.dark) .ppc-card{
  box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--foreground) 8%,transparent);
}
:root:not(.dark) .ppc-card:focus-within{
  box-shadow:0 0 0 4px color-mix(in oklab,var(--primary) 12%,transparent);
}
.ppc-card[data-nudge="true"]{animation:ppc-nudge .45s cubic-bezier(.36,.07,.19,.97)}
@keyframes ppc-nudge{20%{transform:translateX(-7px)}40%{transform:translateX(6px)}60%{transform:translateX(-4px)}80%{transform:translateX(2px)}}
.ppc-field{grid-area:input;position:relative;min-width:0;padding:2px 4px 12px;cursor:text}
.ppc-card[data-expanded="false"] .ppc-field{
  padding:0 2px;
  min-height:34px;
  display:flex;
  align-items:center;
}
.ppc-input{
  display:block;width:100%;min-height:46px;max-height:220px;resize:none;border:0;outline:0;background:transparent;
  color:var(--ppc-fg);font:inherit;font-size:15px;line-height:1.55;letter-spacing:.005em;padding:0 2px;
  overflow-y:hidden;scrollbar-width:thin;touch-action:pan-y;overscroll-behavior:contain;
}
.ppc-card[data-expanded="false"] .ppc-input{
  min-height:24px;
  height:24px;
  font-size:14.5px;
  line-height:24px;
  padding:0 2px;
}
.ppc-input:disabled{opacity:.55}
.ppc-root .ppc-input:focus-visible{outline:none}
.ppc-slash{position:absolute;left:8px;right:8px;bottom:calc(100% - 6px);z-index:30;max-height:264px;overflow:auto;border-radius:14px;border:1px solid var(--ppc-line-strong);background:var(--ppc-surface);backdrop-filter:blur(14px);box-shadow:0 16px 48px rgba(0,0,0,.4);padding:6px;display:flex;flex-direction:column;gap:2px}
.ppc-slash-item{display:flex;align-items:baseline;gap:10px;padding:7px 10px;border-radius:10px;text-align:start;background:transparent;transition:background .12s ease}
.ppc-slash-item[aria-selected="true"]{background:var(--ppc-hover)}
.ppc-slash-name{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--ppc-fg);white-space:nowrap}
.ppc-slash-desc{flex:1;font-size:11px;color:var(--ppc-mute);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ppc-slash-badge{font-size:9px;letter-spacing:.06em;text-transform:uppercase;color:var(--ppc-faint);border:1px solid var(--ppc-line);border-radius:999px;padding:1px 6px}
.ppc-ph{
  position:absolute;left:6px;right:6px;top:2px;font-size:15px;line-height:1.55;color:var(--ppc-faint);pointer-events:none;
  overflow:hidden;white-space:nowrap;text-overflow:ellipsis;
}
.ppc-card[data-expanded="false"] .ppc-ph{
  left:4px;
  right:4px;
  top:50%;
  transform:translateY(-50%);
  font-size:14.5px;
  line-height:1.4;
}
.ppc-caret{
  display:inline-block;width:2px;height:1.05em;margin-inline-start:2px;vertical-align:-2px;
  background:var(--ppc-a2);animation:ppc-blink 1s steps(1) infinite;
}
@keyframes ppc-blink{50%{opacity:0}}

.ppc-files{grid-area:files;display:flex;flex-wrap:wrap;gap:6px;margin:0 2px 10px}
.ppc-file{
  display:inline-flex;align-items:center;gap:6px;height:28px;padding-inline:9px 6px;border-radius:9px;font-size:12px;
  color:var(--ppc-mute);background:var(--ppc-surface);box-shadow:inset 0 0 0 1px var(--ppc-line);max-width:220px;
}
.ppc-file span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ppc-file .ppc-icon{width:11px;height:11px;fill:var(--ppc-a2);flex:none}
.ppc-file button{
  width:18px;height:18px;border-radius:6px;font-size:13px;line-height:1;color:var(--ppc-faint);
  display:grid;place-items:center;flex:none;
}
.ppc-file button:hover{background:var(--ppc-hover);color:var(--ppc-fg)}

.ppc-tools{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:4px;padding-top:4px}
.ppc-left{grid-area:start;display:flex;align-items:center;gap:7px;min-width:0;margin-top:4px;padding-top:4px}
.ppc-right{grid-area:end;display:flex;align-items:center;gap:7px;justify-self:end;min-width:0;margin-top:4px;padding-top:4px}
.ppc-card[data-expanded="false"] .ppc-left,
.ppc-card[data-expanded="false"] .ppc-right{
  margin-top:0;
  padding-top:0;
  gap:0;
}
.ppc-attach-motion,.ppc-send-motion{
  display:inline-flex;
  align-items:center;
  justify-content:center;
  flex:none;
}
.ppc-extra{
  display:inline-flex;
  align-items:center;
  flex:none;
  min-width:0;
}
.ppc-extra-inner{
  display:inline-flex;
  align-items:center;
  gap:7px;
  min-width:0;
  white-space:nowrap;
}
.ppc-extra[data-expanded="false"]{
  position:absolute;
  width:max-content;
  pointer-events:none;
  visibility:hidden;
  transition:visibility 0s linear .12s;
}
.ppc-extra[data-expanded="true"]{
  visibility:visible;
  transition:visibility 0s linear 0s;
}
.ppc-extra-leading[data-expanded="false"]{inset-inline-start:8px;bottom:8px}
.ppc-extra-start[data-expanded="false"]{inset-inline-start:48px;bottom:8px}
.ppc-extra-end[data-expanded="false"]{inset-inline-end:49px;bottom:8px}
.ppc-sep{width:1px;height:18px;flex:none;margin-inline:2px;background:color-mix(in oklab,var(--foreground) 12%,transparent);border-radius:1px}
.ppc-chips{display:flex;flex-wrap:wrap;gap:6px;margin-inline-start:2px}
.ppc-chip{
  display:inline-flex;align-items:center;gap:7px;height:34px;padding-inline:10px 12px;border-radius:11px;font-size:12.5px;font-weight:500;
  color:var(--ppc-mute);background:var(--ppc-surface);box-shadow:inset 0 0 0 1px var(--ppc-line);
  transition:color .2s,background .2s,box-shadow .2s,transform .2s;
}
.ppc-chip .ppc-icon{width:12px;height:12px}
.ppc-chip:hover{color:var(--ppc-fg);background:var(--ppc-hover)}
.ppc-chip[aria-checked="true"]{color:var(--ppc-fg);box-shadow:inset 0 0 0 1px var(--ppc-line-strong)}
.ppc-chip[aria-checked="true"] .ppc-icon{fill:var(--ppc-a2)}
.ppc-chip:active{transform:scale(.96)}

.ppc-model-wrap{display:inline-flex;align-items:center;position:relative;min-width:0}

/* Unified toolbar control language: identical 34px height, 11px radius, 16px icons, subtle glass pill fill & shared ink */
.ppc-action{
  position:relative;width:34px;height:34px;border-radius:11px;display:grid;place-items:center;flex:none;
  color:color-mix(in oklab,var(--foreground) 72%,transparent);
  background:color-mix(in oklab,var(--foreground) 5%,transparent);
  box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--foreground) 8%,transparent);
  transition:background .15s ease,color .15s ease,box-shadow .15s ease,transform .15s ease;
}
.ppc-action svg{width:16px;height:16px;stroke:currentColor;fill:none}
.ppc-action:hover{
  background:color-mix(in oklab,var(--foreground) 10%,transparent);
  color:var(--ppc-fg);
  box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--foreground) 14%,transparent);
}
.ppc-action:active{transform:scale(.95)}
.ppc-action:disabled{opacity:.4;cursor:not-allowed}
.ppc-action:disabled:hover{background:color-mix(in oklab,var(--foreground) 5%,transparent);color:color-mix(in oklab,var(--foreground) 72%,transparent);box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--foreground) 8%,transparent)}

.ppc-pill{
  display:inline-flex;align-items:center;gap:6px;height:34px;padding-inline:10px;border-radius:11px;
  font-size:12.5px;font-weight:500;flex:none;min-width:0;
  color:color-mix(in oklab,var(--foreground) 72%,transparent);
  background:color-mix(in oklab,var(--foreground) 5%,transparent);
  box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--foreground) 8%,transparent);
  transition:background .15s ease,color .15s ease,box-shadow .15s ease,transform .15s ease;
}
.ppc-pill:hover,.ppc-pill[aria-expanded="true"]{
  background:color-mix(in oklab,var(--foreground) 10%,transparent);
  color:var(--ppc-fg);
  box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--foreground) 14%,transparent);
}
.ppc-pill:active{transform:scale(.97)}
.ppc-pill[data-active="true"]{
  color:var(--primary);
  background:color-mix(in oklab,var(--primary) 13%,transparent);
  box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--primary) 30%,transparent);
}
.ppc-pill[data-active="true"]:hover,.ppc-pill[data-active="true"][aria-expanded="true"]{
  background:color-mix(in oklab,var(--primary) 18%,transparent);
  color:var(--primary);
  box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--primary) 38%,transparent);
}
.ppc-pill-ic{flex:none;opacity:.88}
.ppc-chev{flex:none;opacity:.6;transition:transform .25s ease}
.ppc-pill[aria-expanded="true"] .ppc-chev{transform:rotate(180deg);opacity:.9}

.ppc-model{max-width:clamp(100px,26vw,168px);flex:0 1 auto}
.ppc-model .ogb-btn{width:100%}
.ppc-model-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}

.ppc-spin{animation:ppc-spin 1s linear infinite}
@keyframes ppc-spin{to{transform:rotate(360deg)}}

.ppc-send{
  position:relative;width:36px;height:36px;margin-inline-start:2px;border-radius:50%;display:grid;place-items:center;flex:none;
  touch-action:none;
  background:linear-gradient(160deg,var(--ppc-a1),var(--ppc-a2) 48%,var(--ppc-a3));
  box-shadow:inset 0 1px 0 rgba(255,255,255,.55),0 4px 16px var(--ppc-glow);
  transition:transform .2s cubic-bezier(.16,1,.3,1),filter .2s,opacity .2s;
}
.ppc-card[data-expanded="false"] .ppc-send{
  width:34px;
  height:34px;
  margin-inline-start:0;
}
.ppc-send svg{width:17px;height:17px;color:var(--ppc-ink)}
.ppc-card[data-expanded="false"] .ppc-send svg{width:16px;height:16px}
.ppc-send[data-ready="false"]{filter:saturate(.35) brightness(.9);opacity:.55}
.ppc-send:disabled{cursor:not-allowed}
.ppc-card[data-expanded="false"] .ppc-send:disabled{cursor:pointer}
.ppc-send:hover:not(:disabled):not([data-jelly-stretching="true"]){transform:scale(1.06)}
.ppc-send:active:not(:disabled):not([data-jelly-stretching="true"]){transform:scale(.94)}
.ppc-send[data-mode="stop"]{
  background:var(--destructive);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.35),0 4px 18px color-mix(in oklab,var(--destructive) 42%,transparent);
}
.ppc-stop-mark{width:10px;height:10px;border-radius:2.5px;background:#fff}

.ppc-foot{display:flex;width:100%;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;pointer-events:auto}
.ppc-foot-solo{justify-content:center}
.ppc-foot-extra{display:flex;align-items:center;gap:2px;min-width:0}
.ppc-tools-extra{flex:1;min-width:0}
.ppc-hint{font-size:12px;color:var(--ppc-faint);letter-spacing:.01em}
.ppc-hint kbd{
  font:inherit;font-size:11px;padding:1px 6px;border-radius:5px;background:var(--ppc-surface);
  box-shadow:inset 0 0 0 1px var(--ppc-line-strong);color:var(--ppc-mute);
}

.ppc-build{display:flex;flex-direction:column;gap:14px;padding-block:2px 0;padding-inline:0 6px}
.ppc-build-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
.ppc-build-title{font-size:16px;font-weight:600;letter-spacing:-.01em}
.ppc-build-pct{font-size:13px;color:var(--ppc-a2);font-variant-numeric:tabular-nums}
.ppc-progress{height:4px;border-radius:4px;background:var(--ppc-surface);overflow:hidden}
.ppc-progress span{display:block;width:100%;height:4px;border-radius:4px;background:linear-gradient(90deg,var(--ppc-a3),var(--ppc-a1));transform-origin:0 50%;transition:transform .6s cubic-bezier(.16,1,.3,1)}
.ppc-steps{display:grid;gap:8px}
.ppc-step{display:flex;align-items:center;gap:10px;font-size:14px;color:var(--ppc-faint);transition:color .4s}
.ppc-step[data-state="active"]{color:var(--ppc-fg)}
.ppc-step[data-state="done"]{color:var(--ppc-mute)}
.ppc-step-mark{width:16px;height:16px;display:grid;place-items:center;flex:none}
.ppc-step-mark .ppc-icon{width:13px;height:13px;fill:var(--ppc-a2)}
.ppc-step-mark i{width:6px;height:6px;border-radius:1.5px;background:currentColor;opacity:.5}
.ppc-step[data-state="active"] .ppc-step-mark i{opacity:1;background:var(--ppc-a2);box-shadow:8px 0 0 -1px var(--ppc-a2),-8px 0 0 -1px var(--ppc-a2);animation:ppc-spin 1s steps(4) infinite}
.ppc-build-foot{display:flex;justify-content:flex-end}
.ppc-ghost,.ppc-solid{
  display:inline-grid;place-items:center;height:38px;padding-inline:16px;border-radius:11px;font-size:14px;font-weight:550;
  letter-spacing:-.005em;transition:background .2s,filter .2s,transform .2s;
}
.ppc-ghost{background:var(--ppc-surface);box-shadow:inset 0 0 0 1px var(--ppc-line)}
.ppc-ghost:hover{background:var(--ppc-hover)}
.ppc-solid{color:var(--ppc-ink);background:linear-gradient(160deg,var(--ppc-a1),var(--ppc-a2) 55%,var(--ppc-a3));box-shadow:inset 0 1px 0 rgba(255,255,255,.5),0 6px 20px var(--ppc-glow)}
.ppc-solid:hover{filter:brightness(1.06)}
.ppc-ghost:active,.ppc-solid:active{transform:translateY(1px)}

.ppc-done{display:grid;grid-template-columns:1fr auto;gap:22px;align-items:center}
.ppc-done-copy{display:flex;flex-direction:column;gap:8px;min-width:0}
.ppc-done-kicker{display:inline-flex;align-items:center;gap:7px;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--ppc-a2)}
.ppc-done-kicker .ppc-icon{width:12px;height:12px}
.ppc-done-title{font-size:26px;font-weight:650;letter-spacing:-.025em;line-height:1.1}
.ppc-done-prompt{font-size:13.5px;color:var(--ppc-mute);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.ppc-done-actions{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}
.ppc-device{
  width:150px;padding:10px;border-radius:20px;background:var(--ppc-surface);
  box-shadow:inset 0 0 0 1px var(--ppc-line-strong),0 16px 40px -18px rgba(0,0,0,.5);
  display:flex;flex-direction:column;gap:7px;transform:rotate(3deg);
}
.ppc-device[data-kind="screen"]{width:210px;border-radius:14px;transform:rotate(-2deg)}
.ppc-device-top{display:flex;align-items:center;gap:6px;font-size:10px;font-weight:600;color:var(--ppc-fg);white-space:nowrap;overflow:hidden}
.ppc-device-top i{width:12px;height:12px;border-radius:4px;flex:none;background:linear-gradient(160deg,var(--ppc-a1),var(--ppc-a3))}
.ppc-device-hero{height:46px;border-radius:9px;background:linear-gradient(120deg,var(--ppc-a3),var(--ppc-a1) 60%,var(--ppc-surface));opacity:.85}
.ppc-device-row{display:flex;align-items:center;gap:6px}
.ppc-device-row i{width:16px;height:16px;border-radius:5px;background:var(--ppc-hover);flex:none}
.ppc-device-row span{height:6px;flex:1;border-radius:3px;background:linear-gradient(90deg,var(--ppc-hover),var(--ppc-line-strong),var(--ppc-hover));background-size:200% 100%;animation:ppc-shim 1.8s linear infinite}
.ppc-device-row:nth-child(4) span{width:70%;flex:none}
@keyframes ppc-shim{to{background-position:-200% 0}}
.ppc-device-tabs{display:flex;justify-content:space-around;padding-top:6px;border-top:1px solid var(--ppc-line)}
.ppc-device-tabs i{width:10px;height:10px;border-radius:3px;background:var(--ppc-line-strong)}
.ppc-device-tabs i:first-child{background:var(--ppc-a2)}

@media (max-width:760px){
  .ppc-root[data-reserve-height="true"]{min-height:122px}
  .ppc-stage[data-expanded="true"]{border-radius:20px}
  .ppc-stage[data-expanded="false"]{width:min(320px,86%);border-radius:24px}
  .ppc-card[data-expanded="true"]{padding:12px 12px 10px}
  .ppc-card[data-expanded="true"] .ppc-field{padding:2px 2px 10px}
  .ppc-card[data-expanded="true"] .ppc-input{min-height:42px}
  .ppc-done{grid-template-columns:1fr}
  .ppc-device{justify-self:center}
  .ppc-hint{display:none}
}
@media (max-width:420px){
  .ppc-chip{height:32px;padding-inline:8px 9px;font-size:12px}
  .ppc-input,.ppc-ph{font-size:14.5px}
  .ppc-tools{gap:5px}
  .ppc-card[data-expanded="true"] .ppc-left,
  .ppc-card[data-expanded="true"] .ppc-right,
  .ppc-extra-inner{gap:5px}
  .ppc-action{width:32px;height:32px;border-radius:10px}
  .ppc-pill{height:32px;padding-inline:8px;border-radius:10px;font-size:12px;gap:5px}
  .ppc-model{max-width:128px}
}
@media (max-width:360px){
  .ppc-model{max-width:104px}
  .ppc-send{width:34px;height:34px}
}
@media (prefers-reduced-motion:reduce){
  .ppc-root *{animation:none;transition-duration:.01ms}
}
`;
