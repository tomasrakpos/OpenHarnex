// Harnex Studio workspace (lazy chunk). Composes the toolbar, the left
// library/layers column, the isolated canvas, and the right inspector; owns
// keyboard shortcuts, autosave and version snapshots.

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { X } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Canvas, type CanvasContextMenuRequest } from "./canvas/Canvas";
import { createDocument } from "./engine/document";
import { collectDocIconKeys, ensureIconKeys, registerCustomIcons, subscribeIcons } from "./engine/iconRegistry";
import { useStudioT } from "./i18n";
import { CodePanel } from "./panels/CodePanel";
import { DesignPanel } from "./panels/DesignPanel";
import { ExportDialog, PreviewDialog, SettingsDialog } from "./panels/Dialogs";
import { InteractPanel } from "./panels/InteractPanel";
import { LayersPanel } from "./panels/LayersPanel";
import { LibraryPanel } from "./panels/LibraryPanel";
import { ContextMenu, type ContextMenuState } from "./shell/ContextMenu";
import { stepZoom, Toolbar } from "./shell/Toolbar";
import { AiDraftCard } from "./shell/AiDraftCard";
import { BottomDock } from "./shell/BottomDock";
import { addVersion, lastProjectId, listProjects, loadProject, rememberLastProject, saveProject } from "./state/persistence";
import { useStudioStore, type LeftTab, type RightTab } from "./state/store";
import { cn } from "@/lib/utils";

const AUTOSAVE_MS = 900;
const AUTO_VERSION_MS = 5 * 60_000;
let booted = false;

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return !!el.closest("[role=dialog], .monaco-editor, [role=menu]");
}

function handleShortcut(e: KeyboardEvent, actions: { fit: () => void }): void {
  if (isEditableTarget(e.target)) return;
  const s = useStudioStore.getState();
  const mod = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();
  const run = (fn: () => void) => {
    e.preventDefault();
    fn();
  };
  if (mod && key === "z") return run(e.shiftKey ? s.redo : s.undo);
  if (mod && key === "y") return run(s.redo);
  if (mod && key === "s") {
    return run(() => {
      void addVersion(s.doc, "⌘S").then(() => toast.success(useStudioStore.getState().doc.name + " ✓"));
    });
  }
  if (mod && (key === "=" || key === "+")) return run(() => stepZoom(1));
  if (mod && key === "-") return run(() => stepZoom(-1));
  if (mod && key === "0") return run(actions.fit);
  if (!mod && !e.altKey) {
    if (key === "v") return run(() => s.setCanvasTool("select"));
    if (key === "m") return run(() => s.setCanvasTool("move"));
    if (key === "h") return run(() => s.setCanvasTool("pan"));
    // M8: breakpoint shortcuts — 1 desktop, 2 tablet, 3 mobile.
    if (key === "1") return run(() => s.setBreakpoint("base"));
    if (key === "2") return run(() => s.setBreakpoint("tablet"));
    if (key === "3") return run(() => s.setBreakpoint("mobile"));
  }
  if (s.aiDraft) return; // structural edits are paused while an AI draft is previewed
  if (mod && key === "d") return run(s.duplicateSelection);
  if (mod && key === "c") return run(s.copySelection);
  if (mod && key === "x") return run(s.cutSelection);
  if (mod && key === "v") return run(s.paste);
  if (mod && key === "g") return run(s.groupSelection);
  if (!mod && (key === "delete" || key === "backspace")) return run(s.removeSelection);
  if (!mod && s.selection.length && !s.editingTextId) {
    const step = e.shiftKey ? 10 : 1;
    if (e.key === "ArrowLeft") return run(() => s.nudgeSelection(-step, 0, "nudge"));
    if (e.key === "ArrowRight") return run(() => s.nudgeSelection(step, 0, "nudge"));
    if (e.key === "ArrowUp") return run(() => s.nudgeSelection(0, -step, "nudge"));
    if (e.key === "ArrowDown") return run(() => s.nudgeSelection(0, step, "nudge"));
  }
  if (key === "escape") return run(s.selectParent);
}

/** Below this width the side panels become drawers over the canvas (one at a time). */
const PHONE_QUERY = "(max-width: 1023px)";

function useIsPhone(): boolean {
  const [phone, setPhone] = React.useState(() => typeof window !== "undefined" && !!window.matchMedia?.(PHONE_QUERY).matches);
  React.useEffect(() => {
    const mq = window.matchMedia?.(PHONE_QUERY);
    if (!mq) return;
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return phone;
}

/** Sliding-pill navbar + liquid-glass close button (inspired by Settings & TopBar). */
function TabStrip<T extends string>({
  value,
  onChange,
  tabs,
  label,
  onClose,
  closeLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  tabs: { value: T; label: string }[];
  label: string;
  onClose: () => void;
  closeLabel: string;
}) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-[var(--border)] px-2">
      <Tabs value={value} onValueChange={(v) => onChange(v as T)} className="min-w-0 flex-1">
        <TabsList
          aria-label={label}
          className="w-full [&_[role=tab]]:min-h-7 [&_[role=tab]]:flex-1 [&_[role=tab]]:px-2 [&_[role=tab]]:py-1 [&_[role=tab]]:text-[11.5px]"
        >
          {tabs.map((tab) => (
            <TabsTrigger key={tab.value} value={tab.value}>
              <span className="truncate">{tab.label}</span>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <button
        type="button"
        onClick={onClose}
        aria-label={closeLabel}
        title={closeLabel}
        className="grid size-7 shrink-0 place-items-center rounded-[8px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--hx-hover)] hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

const LEFT_WIDTH_KEY = "openharnex.studio.leftWidth";
const RIGHT_WIDTH_KEY = "openharnex.studio.rightWidth";
const DEFAULT_LEFT_WIDTH = 272;
const DEFAULT_RIGHT_WIDTH = 320;

function readSavedWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key);
    const num = raw ? Number(raw) : NaN;
    if (Number.isFinite(num)) return Math.min(max, Math.max(min, Math.round(num)));
  } catch {
    // ignore storage failures
  }
  return fallback;
}

export default function StudioWorkspace({ onClose }: { onClose: () => void }) {
  const t = useStudioT();
  const [ready, setReady] = React.useState(booted);
  const [fitSignal, setFitSignal] = React.useState(0);
  const [menu, setMenu] = React.useState<ContextMenuState | null>(null);
  const [dialog, setDialog] = React.useState<"preview" | "export" | "settings" | null>(null);
  const phone = useIsPhone();
  const reduceMotion = useReducedMotion();
  const wide = typeof window !== "undefined" ? window.innerWidth >= 1100 : true;
  const [leftOpen, setLeftOpen] = React.useState(wide);
  const [rightOpen, setRightOpen] = React.useState(typeof window !== "undefined" ? window.innerWidth >= 1024 : true);
  const [leftWidth, setLeftWidth] = React.useState(() => readSavedWidth(LEFT_WIDTH_KEY, DEFAULT_LEFT_WIDTH, 216, 520));
  const [rightWidth, setRightWidth] = React.useState(() => readSavedWidth(RIGHT_WIDTH_KEY, DEFAULT_RIGHT_WIDTH, 280, 540));
  const [resizingSide, setResizingSide] = React.useState<"left" | "right" | null>(null);

  const startResize = React.useCallback(
    (side: "left" | "right") => (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || phone) return;
      e.preventDefault();
      const startX = e.clientX;
      const startW = side === "left" ? leftWidth : rightWidth;
      const isRtl = getComputedStyle(document.documentElement).direction === "rtl";
      setResizingSide(side);
      const onMove = (ev: PointerEvent) => {
        const rawDelta = ev.clientX - startX;
        const signed = side === "left" ? (isRtl ? -rawDelta : rawDelta) : isRtl ? rawDelta : -rawDelta;
        if (side === "left") {
          const next = Math.min(520, Math.max(216, Math.round(startW + signed)));
          setLeftWidth(next);
          try {
            localStorage.setItem(LEFT_WIDTH_KEY, String(next));
          } catch {
            // ignore
          }
        } else {
          const next = Math.min(540, Math.max(280, Math.round(startW + signed)));
          setRightWidth(next);
          try {
            localStorage.setItem(RIGHT_WIDTH_KEY, String(next));
          } catch {
            // ignore
          }
        }
      };
      const onUp = () => {
        setResizingSide(null);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [leftWidth, rightWidth, phone],
  );
  // Phones/tablets: panels are drawers over the canvas — only one at a time.
  const toggleLeft = React.useCallback(() => {
    setLeftOpen((v) => {
      if (!v && window.matchMedia?.(PHONE_QUERY).matches) setRightOpen(false);
      return !v;
    });
  }, []);
  const toggleRight = React.useCallback(() => {
    setRightOpen((v) => {
      if (!v && window.matchMedia?.(PHONE_QUERY).matches) setLeftOpen(false);
      return !v;
    });
  }, []);
  React.useEffect(() => {
    if (phone && leftOpen && rightOpen) setLeftOpen(false);
  }, [phone]); // eslint-disable-line react-hooks/exhaustive-deps
  const leftTab = useStudioStore((s) => s.leftTab);
  const rightTab = useStudioStore((s) => s.rightTab);
  const aiDraft = useStudioStore((s) => !!s.aiDraft);
  const mobileTemplate = useStudioStore((s) => s.breakpoint === "mobile");
  const aiOpen = useStudioStore((s) => s.aiOpen);

  // Universal icons: keep the custom-icon cache in sync and preload the set
  // chunks this document references. Non-reactive on purpose — the workspace
  // must not re-render on every doc change; only chunk arrivals re-render.
  const [, setIconTick] = React.useState(0);
  React.useEffect(() => {
    const sync = () => {
      const d = useStudioStore.getState().doc;
      registerCustomIcons(d.customIcons);
      void ensureIconKeys(collectDocIconKeys(d));
    };
    sync();
    const unsub = useStudioStore.subscribe(sync);
    const unsubIcons = subscribeIcons(() => setIconTick((n) => n + 1));
    return () => {
      unsub();
      unsubIcons();
    };
  }, []);
  const fit = React.useCallback(() => {
    useStudioStore.getState().setAutoFit(true);
    setFitSignal((n) => n + 1);
  }, []);

  // ---- boot: restore the last project (or create one) --------------------
  React.useEffect(() => {
    if (booted) return;
    let alive = true;
    void (async () => {
      let doc = null;
      const last = lastProjectId();
      if (last) doc = await loadProject(last).catch(() => null);
      if (!doc) {
        const list = await listProjects().catch(() => []);
        if (list[0]) doc = await loadProject(list[0].id).catch(() => null);
      }
      if (!doc) {
        doc = createDocument(t("studio.untitled"));
        await saveProject(doc).catch(() => undefined);
      }
      if (!alive) return;
      rememberLastProject(doc.id);
      useStudioStore.getState().load(doc);
      useStudioStore.getState().setSaveStatus("saved", doc.updatedAt);
      booted = true;
      setReady(true);
    })();
    return () => {
      alive = false;
    };
  }, [t]);

  // ---- autosave (debounced) + periodic version snapshots -----------------
  React.useEffect(() => {
    if (!ready) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastVersionAt = Date.now();
    let pending = false;
    const flush = async () => {
      timer = undefined;
      if (!pending) return;
      pending = false;
      const store = useStudioStore.getState();
      const doc = store.doc;
      store.setSaveStatus("saving");
      try {
        await saveProject(doc);
        if (Date.now() - lastVersionAt > AUTO_VERSION_MS) {
          lastVersionAt = Date.now();
          await addVersion(doc, t("studio.settings.versionAuto"));
        }
        if (!pending) useStudioStore.getState().setSaveStatus("saved", Date.now());
      } catch {
        useStudioStore.getState().setSaveStatus("error");
      }
    };
    const unsub = useStudioStore.subscribe((s, prev) => {
      if (s.doc.id !== prev.doc.id) {
        rememberLastProject(s.doc.id);
        lastVersionAt = Date.now();
        return;
      }
      if (s.doc === prev.doc) return;
      pending = true;
      s.setSaveStatus("unsaved");
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void flush(), AUTOSAVE_MS);
    });
    const beforeUnload = () => {
      if (pending) void saveProject(useStudioStore.getState().doc);
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      unsub();
      window.removeEventListener("beforeunload", beforeUnload);
      if (timer) clearTimeout(timer);
      if (pending) void saveProject(useStudioStore.getState().doc).catch(() => undefined);
    };
  }, [ready, t]);

  // ---- engine notices -> toasts ------------------------------------------
  React.useEffect(
    () =>
      useStudioStore.subscribe((s, prev) => {
        if (s.notice && s.notice !== prev.notice) {
          if (s.notice.kind === "error") toast.error(s.notice.text);
          else toast(s.notice.text);
        }
      }),
    [],
  );

  // ---- shortcuts, page chrome ----------------------------------------------
  const onKeyDown = React.useCallback((e: KeyboardEvent) => handleShortcut(e, { fit }), [fit]);
  React.useEffect(() => {
    window.addEventListener("keydown", onKeyDown);
    const root = document.documentElement;
    root.classList.add("studio-open");
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      root.classList.remove("studio-open");
    };
  }, [onKeyDown]);

  // The Studio always opens with the normal bar, never mid-conversation with the AI box left open.
  React.useEffect(() => () => useStudioStore.getState().setAiOpen(false), []);

  const openMenu = React.useCallback((x: number, y: number) => setMenu({ x, y }), []);
  const onCanvasMenu = React.useCallback((req: CanvasContextMenuRequest) => setMenu({ x: req.x, y: req.y }), []);

  const leftTabs: { value: LeftTab; label: string }[] = [
    { value: "components", label: t("studio.left.components") },
    { value: "layers", label: t("studio.left.layers") },
  ];
  const rightTabs: { value: RightTab; label: string }[] = [
    { value: "design", label: t("studio.right.design") },
    { value: "interact", label: t("studio.right.interact") },
    { value: "code", label: t("studio.right.code") },
  ];
  // Desktop: panels sit beside the canvas. Phones: they slide over it.
  const panelMotion = (side: "left" | "right") =>
    reduceMotion
      ? { initial: false as const }
      : phone
        ? {
            initial: { x: side === "left" ? "-100%" : "100%" },
            animate: { x: 0 },
            exit: { x: side === "left" ? "-100%" : "100%" },
            transition: { type: "tween" as const, duration: 0.22, ease: [0.22, 1, 0.36, 1] as [number, number, number, number] },
          }
        : {
            initial: { opacity: 0 },
            animate: { opacity: 1 },
            exit: { opacity: 0, transition: { duration: 0.08 } },
            transition: { duration: 0.14 },
          };
  const closeLabel = t("studio.panel.close");

  return (
    <div
      className="hx-theme studio-enter fixed inset-0 z-[80] flex flex-col bg-[var(--background)] text-foreground"
      role="application"
      aria-label={t("studio.title")}
    >
      <Toolbar
        onClose={onClose}
        onFit={fit}
        onPreview={() => setDialog("preview")}
        onExport={() => setDialog("export")}
        onSettings={() => setDialog("settings")}
        leftOpen={leftOpen}
        rightOpen={rightOpen}
        onToggleLeft={toggleLeft}
        onToggleRight={toggleRight}
      />
      {!ready ? (
        <div className="grid flex-1 place-items-center" role="status">
          <span className="flex items-center gap-2 text-[13px] text-[var(--muted-foreground)]">
            <span className="size-4 animate-spin rounded-full border-2 border-[var(--primary)]/30 border-t-[var(--primary)]" />
            {t("studio.loading")}
          </span>
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <AnimatePresence initial={false}>
            {phone && (leftOpen || rightOpen) ? (
              <motion.button
                key="hx-backdrop"
                type="button"
                aria-label={closeLabel}
                className="absolute inset-0 z-[5] cursor-default bg-black/30"
                initial={reduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
                onClick={() => {
                  setLeftOpen(false);
                  setRightOpen(false);
                }}
              />
            ) : null}
          </AnimatePresence>

          <AnimatePresence initial={false}>
            {leftOpen ? (
              <motion.aside
                key="hx-left"
                {...panelMotion("left")}
                style={phone ? undefined : { width: leftWidth }}
                className={cn(
                  "flex flex-col border-e border-[var(--border)] bg-[var(--surface-1)]",
                  phone ? "absolute inset-y-0 start-0 z-[6] w-[min(300px,86vw)] shadow-2xl" : "relative z-[3] shrink-0",
                )}
              >
                <TabStrip
                  value={leftTab}
                  onChange={(v) => useStudioStore.getState().setLeftTab(v)}
                  tabs={leftTabs}
                  label="Left panel"
                  onClose={() => setLeftOpen(false)}
                  closeLabel={closeLabel}
                />
                <div className="hx-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
                  {leftTab === "components" ? <LibraryPanel /> : <LayersPanel onContextMenu={openMenu} />}
                </div>
                {!phone ? (
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize left panel"
                    title="Drag to resize · Double-click to reset"
                    onPointerDown={startResize("left")}
                    onDoubleClick={() => {
                      setLeftWidth(DEFAULT_LEFT_WIDTH);
                      try {
                        localStorage.setItem(LEFT_WIDTH_KEY, String(DEFAULT_LEFT_WIDTH));
                      } catch {
                        // ignore
                      }
                    }}
                    className={cn(
                      "group absolute inset-y-0 -end-[3px] z-20 w-[6px] cursor-col-resize touch-none",
                    )}
                  >
                    <span
                      className={cn(
                        "pointer-events-none absolute inset-y-0 start-[2.5px] w-[2px] rounded-full transition-colors duration-150",
                        resizingSide === "left" ? "bg-[var(--primary)]" : "bg-transparent group-hover:bg-[var(--primary)]/55",
                      )}
                    />
                  </div>
                ) : null}
              </motion.aside>
            ) : null}
          </AnimatePresence>

          <main className="@container relative flex min-w-0 flex-1 flex-col">
            <Canvas onContextMenu={onCanvasMenu} onKeyDown={onKeyDown} fitSignal={fitSignal} />
            <div
              className={cn(
                "pointer-events-none absolute inset-x-0 bottom-3 z-[2] @max-[640px]:bottom-[max(0.75rem,env(safe-area-inset-bottom))]",
                // Mobile template: the bar lives in a phone-wide box (≤ 400px, centred under the frame). Its
                // container-query tiers then see a phone, so it is the compact dock — never wider than the
                // 390px device frame — even when the canvas itself is wide.
                mobileTemplate && "@container mx-auto max-w-[25rem]",
              )}
            >
              <div className="flex justify-center px-2">
                <BottomDock onFit={fit} />
              </div>
            </div>
            {aiDraft && !aiOpen ? (
              <div
                className={cn(
                  // above the "AI" chip that floats over the bar: bar (48) + chip (32) + gaps
                  "absolute inset-x-0 bottom-28 z-[3] flex justify-center px-4 @max-[640px]:bottom-[calc(10rem+env(safe-area-inset-bottom,0px))]",
                  // the Mobile template always shows the dock: two rows on windows < 1024px, one row above
                  mobileTemplate && "max-lg:bottom-[calc(10rem+env(safe-area-inset-bottom,0px))] lg:bottom-[calc(7.5rem+env(safe-area-inset-bottom,0px))]",
                )}
              >
                <AiDraftCard floating />
              </div>
            ) : null}
          </main>

          <AnimatePresence initial={false}>
            {rightOpen ? (
              <motion.aside
                key="hx-right"
                {...panelMotion("right")}
                style={phone ? undefined : { width: rightWidth }}
                className={cn(
                  "flex flex-col border-s border-[var(--border)] bg-[var(--surface-1)]",
                  phone ? "absolute inset-y-0 end-0 z-[6] w-[min(320px,90vw)] shadow-2xl" : "relative z-[3] shrink-0",
                )}
              >
                {!phone ? (
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize right panel"
                    title="Drag to resize · Double-click to reset"
                    onPointerDown={startResize("right")}
                    onDoubleClick={() => {
                      setRightWidth(DEFAULT_RIGHT_WIDTH);
                      try {
                        localStorage.setItem(RIGHT_WIDTH_KEY, String(DEFAULT_RIGHT_WIDTH));
                      } catch {
                        // ignore
                      }
                    }}
                    className="group absolute inset-y-0 -start-[3px] z-20 w-[6px] cursor-col-resize touch-none"
                  >
                    <span
                      className={cn(
                        "pointer-events-none absolute inset-y-0 start-[2.5px] w-[2px] rounded-full transition-colors duration-150",
                        resizingSide === "right" ? "bg-[var(--primary)]" : "bg-transparent group-hover:bg-[var(--primary)]/55",
                      )}
                    />
                  </div>
                ) : null}
                <TabStrip
                  value={rightTab}
                  onChange={(v) => useStudioStore.getState().setRightTab(v)}
                  tabs={rightTabs}
                  label="Inspector"
                  onClose={() => setRightOpen(false)}
                  closeLabel={closeLabel}
                />
                <div className="hx-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
                  {rightTab === "design" ? <DesignPanel /> : rightTab === "interact" ? <InteractPanel /> : <CodePanel />}
                </div>
              </motion.aside>
            ) : null}
          </AnimatePresence>
          {resizingSide ? <div className="fixed inset-0 z-[99] cursor-col-resize select-none" aria-hidden="true" /> : null}
        </div>
      )}

      <AnimatePresence>
        {menu ? (
          <ContextMenu
            key="hx-context-menu"
            state={menu}
            onClose={() => setMenu(null)}
            onExportComponent={() => setDialog("export")}
          />
        ) : null}
      </AnimatePresence>
      <PreviewDialog open={dialog === "preview"} onOpenChange={(o) => setDialog(o ? "preview" : null)} />
      <ExportDialog open={dialog === "export"} onOpenChange={(o) => setDialog(o ? "export" : null)} />
      <SettingsDialog open={dialog === "settings"} onOpenChange={(o) => setDialog(o ? "settings" : null)} />
    </div>
  );
}
