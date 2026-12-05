// Floating canvas bar (bottom-center): breakpoint switcher + zoom + quick tool controls.
// Always visible — on phones it also carries undo/redo, which the compact header hides.
//
// The layout follows the width of the box the bar lives in — the canvas area (`<main class="@container">`
// in StudioWorkspace), not the viewport, so it also holds when the side panels are dragged wide:
//
//   ≥ 640px   one pill row, as it has always been:
//               [undo redo] [tools] │ screen size · scope │ zoom
//   < 640px   a two-row, touch-sized dock that always fits inside its frame (phones):
//               row 1   undo redo │ select move pan │ snap outlines
//               row 2   desktop tablet mobile │ − 100% + fit
//             The chip that floats above the bar ("AI", which turns the bar into the AI chat box) belongs
//             to BottomDock, which also owns this bar's morph; the "All screens / Only <screen>" scope
//             toggle lives in the Design panel.
//   ≤ 340px   same dock with 32px targets (320px phones, foldables); ≤ 300px also drops the dividers.
//
// The Mobile template always gets the dock: StudioWorkspace then wraps the bar in a phone-wide
// container (≤ 400px), so on a desktop canvas it stays as narrow as the 390px device frame above it.
// (Wide canvases drop the tools row on ≥ 1024px windows, where the header already has those tools.)
//
// Tailwind needs complete class strings, so each `@max-[…]:` prefix is spelled out in full. Utilities
// sit in a cascade layer and lose to the unlayered rules of the tabs / glass-button components, so the
// few overrides aimed at those components carry `!`.

import { Hand, Magnet, Maximize, Minus, Monitor, MousePointer2, Move, Plus, Redo2, Scan, Smartphone, SquareDashed, Tablet, Undo2 } from "lucide-react";
import * as React from "react";
import { GlassButton } from "@/components/ui/glass-button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Breakpoint } from "../engine/types";
import { useStudioT } from "../i18n";
import { useStudioStore, type CanvasTool } from "../state/store";
import { deviceWidth } from "../canvas/fit";
import { stepZoom, ZOOM_STEPS } from "./Toolbar";
import { cn } from "@/lib/utils";

function BarBtn({
  label,
  onClick,
  disabled,
  active,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-full text-[var(--muted-foreground)] transition-colors hover:bg-[var(--hx-hover)] hover:text-foreground disabled:pointer-events-none disabled:opacity-35 [&_svg]:size-[14px]",
        // Phone dock: 36px touch targets (32px on very small screens).
        "@max-[640px]:size-9 @max-[640px]:[&_svg]:size-[18px] @max-[640px]:active:bg-[var(--hx-hover)]",
        "@max-[340px]:size-8 @max-[340px]:[&_svg]:size-[17px]",
        active && "bg-[var(--primary-soft)] text-[var(--primary)] hover:bg-[var(--primary-soft)] hover:text-[var(--primary)]",
        className,
      )}
    >
      {children}
    </button>
  );
}

function Sep({ className }: { className?: string }) {
  return <span className={cn("mx-0.5 h-5 w-px shrink-0 bg-[var(--border)] @max-[640px]:mx-0", className)} aria-hidden />;
}

export function ViewportBar({ onFit }: { onFit: () => void }) {
  const t = useStudioT();
  const bp = useStudioStore((s) => s.breakpoint);
  const zoom = useStudioStore((s) => s.zoom);
  const autoFit = useStudioStore((s) => s.autoFit);
  const canvasTool = useStudioStore((s) => s.canvasTool);
  const snapGrid = useStudioStore((s) => s.snapGrid);
  const showOutlines = useStudioStore((s) => s.showOutlines);
  const canUndo = useStudioStore((s) => s.past.length > 0 && !s.aiDraft);
  const canRedo = useStudioStore((s) => s.future.length > 0 && !s.aiDraft);
  const s = useStudioStore.getState();

  const doc = useStudioStore((st) => st.doc);
  const devices: { bp: Breakpoint; shortcut: string; icon: React.ReactNode }[] = [
    { bp: "base", shortcut: "1", icon: <Monitor className="size-3.5" /> },
    { bp: "tablet", shortcut: "2", icon: <Tablet className="size-3.5" /> },
    { bp: "mobile", shortcut: "3", icon: <Smartphone className="size-3.5" /> },
  ];

  return (
    <div
      data-studio-viewport-bar=""
      className={cn(
        "glass-card pointer-events-auto flex touch-manipulation items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-1)]/92 px-2 py-1 shadow-[0_6px_24px_-8px_rgba(0,0,0,0.28)]",
        // Phone dock: fill the frame (up to 384px, so it stays inside a 390px phone) in two evenly spread rows.
        "@max-[640px]:w-full @max-[640px]:max-w-[24rem] @max-[640px]:flex-wrap @max-[640px]:justify-between @max-[640px]:gap-y-0 @max-[640px]:rounded-[20px]! @max-[640px]:p-1.5",
      )}
    >
      {/* ── Row 1 (phones): history · tools · toggles ─────────────────────── */}
      <div className="flex items-center gap-1 sm:hidden @max-[640px]:gap-0.5">
        <BarBtn label={t("studio.undo")} onClick={s.undo} disabled={!canUndo}>
          <Undo2 className="rtl:-scale-x-100" />
        </BarBtn>
        <BarBtn label={t("studio.redo")} onClick={s.redo} disabled={!canRedo}>
          <Redo2 className="rtl:-scale-x-100" />
        </BarBtn>
      </div>
      <Sep className="sm:hidden @max-[300px]:hidden" />

      {/* Mobile/tablet quick tool toggle: the same liquid bar as the breakpoint switcher below it. The wrapper
          carries lg:hidden (the bar's own class would lose to the unlayered tab styles). */}
      <div className="flex items-center lg:hidden">
        <Tabs value={canvasTool} onValueChange={(v) => s.setCanvasTool(v as CanvasTool)}>
          <TabsList
            aria-label="Quick tools"
            className="[&_[role=tab]]:min-h-6 [&_[role=tab]]:px-2 [&_[role=tab]]:py-0.5 @max-[640px]:[&_[role=tab]]:min-h-8! @max-[640px]:[&_[role=tab]]:px-2.5! @max-[640px]:[&_[role=tab]_svg]:size-4! @max-[340px]:[&_[role=tab]]:px-2!"
          >
            {(
              [
                ["select", <MousePointer2 key="s" />, t("studio.tool.select")],
                ["move", <Move key="m" />, t("studio.tool.move")],
                ["pan", <Hand key="h" />, t("studio.tool.pan")],
              ] as [CanvasTool, React.ReactNode, string][]
            ).map(([tool, icon, label]) => (
              <TabsTrigger key={tool} value={tool} title={label} aria-label={label}>
                {icon}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
      <Sep className="hidden max-lg:@max-[640px]:block @max-[300px]:hidden!" />
      {/* Its trailing divider only exists in the one-row pill. */}
      <div className="flex items-center gap-0.5 lg:hidden">
        <BarBtn active={snapGrid} label={t("studio.tool.snap")} onClick={() => s.setSnapGrid(!snapGrid)}>
          <Magnet />
        </BarBtn>
        <BarBtn active={showOutlines} label={t("studio.tool.outlines")} onClick={() => s.setShowOutlines(!showOutlines)}>
          {/* Scan and Maximize (Fit) are near-twins. The phone dock stacks Outlines directly above Fit, so
              there it shows a dashed square instead; the one-row pill keeps the original Scan icon. */}
          <Scan className="@max-[640px]:hidden" />
          <SquareDashed className="hidden @max-[640px]:block" />
        </BarBtn>
        <Sep className="@max-[640px]:hidden" />
      </div>

      {/* Forces row 2 onto its own line in the phone dock (a no-op everywhere else). */}
      <span aria-hidden="true" className="hidden h-1.5 basis-full max-lg:@max-[640px]:block" />

      {/* ── Row 2 (phones): screen size · zoom ────────────────────────────── */}
      <div className="flex items-center gap-1">
        {/* Sliding-pill Breakpoint Switcher */}
        <Tabs value={bp} onValueChange={(v) => s.setBreakpoint(v as Breakpoint)}>
          <TabsList
            aria-label="Breakpoint"
            className="[&_[role=tab]]:min-h-6 [&_[role=tab]]:px-2 [&_[role=tab]]:py-0.5 @max-[640px]:[&_[role=tab]]:min-h-8! @max-[640px]:[&_[role=tab]]:px-2.5! @max-[640px]:[&_[role=tab]_svg]:size-4! @max-[340px]:[&_[role=tab]]:px-2!"
          >
            {devices.map((d) => (
              <TabsTrigger
                key={d.bp}
                value={d.bp}
                title={`${t(`studio.bp.${d.bp}`)} · ${deviceWidth(doc.settings, d.bp)}px · ${d.shortcut}`}
                aria-label={t(`studio.bp.${d.bp}`)}
              >
                {d.icon}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {/* M8: live frame-width feedback. Hidden on phones (viewport < 640px) to keep the dock compact; shown
            in the pill and in a dock that has room for it (≥ 360px wide, e.g. the Mobile template on desktop). */}
        <span
          className="hidden shrink-0 font-mono text-[10px] tabular-nums text-[var(--muted-foreground)] sm:@min-[360px]:inline"
          aria-hidden="true"
        >
          {deviceWidth(doc.settings, bp)}px
        </span>
      </div>

      <Sep className="@max-[300px]:hidden" />

      <div className="flex items-center gap-1 @max-[340px]:gap-0">
        <BarBtn
          label={`${t("studio.zoomOut")} (⌘−)`}
          onClick={() => stepZoom(-1)}
          disabled={zoom <= ZOOM_STEPS[0]! + 0.001}
        >
          <Minus />
        </BarBtn>
        <button
          type="button"
          onClick={() => s.setZoom(1)}
          title={`${t("studio.zoomReset")} (100%)`}
          aria-label={`${t("studio.zoomReset")} (100%)`}
          className="h-7 min-w-[44px] shrink-0 rounded-full px-1.5 text-center text-[11.5px] font-medium tabular-nums text-foreground transition-colors hover:bg-[var(--hx-hover)] @max-[640px]:h-9 @max-[640px]:min-w-[46px] @max-[640px]:text-[12.5px] @max-[640px]:active:bg-[var(--hx-hover)] @max-[340px]:h-8 @max-[340px]:min-w-10 @max-[340px]:px-1"
        >
          {Math.round(zoom * 100)}%
        </button>
        <BarBtn
          label={`${t("studio.zoomIn")} (⌘+)`}
          onClick={() => stepZoom(1)}
          disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]! - 0.001}
        >
          <Plus />
        </BarBtn>
        <GlassButton
          variant="icon"
          size="xs"
          title={`${t("studio.zoomFit")} (⌘0)`}
          aria-label={`${t("studio.zoomFit")} (⌘0)`}
          onClick={onFit}
          active={autoFit}
          className="@max-[640px]:[&>.ogb-inner]:size-9! @max-[340px]:[&>.ogb-inner]:size-8!"
        >
          <Maximize className="size-3.5 @max-[640px]:size-[17px]" />
        </GlassButton>
      </div>
    </div>
  );
}
