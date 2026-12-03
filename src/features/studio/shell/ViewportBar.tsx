// Floating canvas bar (bottom-center): breakpoint switcher + zoom + quick tool controls.
// Always visible — on phones it also carries undo/redo, which the compact header hides.

import { Hand, Magnet, Maximize, Minus, Monitor, MousePointer, MousePointer2, Move, Plus, Redo2, Scan, Smartphone, Tablet, Undo2 } from "lucide-react";
import * as React from "react";
import { GlassButton } from "@/components/ui/glass-button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Breakpoint } from "../engine/types";
import { useStudioT } from "../i18n";
import { useStudioStore, type CanvasTool } from "../state/store";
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
        active && "bg-[var(--primary-soft)] text-[var(--primary)] hover:bg-[var(--primary-soft)] hover:text-[var(--primary)]",
        className,
      )}
    >
      {children}
    </button>
  );
}

function Sep({ className }: { className?: string }) {
  return <span className={cn("mx-0.5 h-5 w-px shrink-0 bg-[var(--border)]", className)} aria-hidden />;
}

export function ViewportBar({ onFit }: { onFit: () => void }) {
  const t = useStudioT();
  const bp = useStudioStore((s) => s.breakpoint);
  const responsiveOverride = useStudioStore((s) => s.responsiveOverride);
  const zoom = useStudioStore((s) => s.zoom);
  const autoFit = useStudioStore((s) => s.autoFit);
  const canvasTool = useStudioStore((s) => s.canvasTool);
  const interactiveCanvas = useStudioStore((s) => s.interactiveCanvas);
  const has21stNodes = useStudioStore((s) => Object.values(s.doc.nodes).some((n) => n.type === "component-21st" && !n.hidden));
  const snapGrid = useStudioStore((s) => s.snapGrid);
  const showOutlines = useStudioStore((s) => s.showOutlines);
  const canUndo = useStudioStore((s) => s.past.length > 0 && !s.aiDraft);
  const canRedo = useStudioStore((s) => s.future.length > 0 && !s.aiDraft);
  const s = useStudioStore.getState();

  const devices: { bp: Breakpoint; icon: React.ReactNode }[] = [
    { bp: "base", icon: <Monitor className="size-3.5" /> },
    { bp: "tablet", icon: <Tablet className="size-3.5" /> },
    { bp: "mobile", icon: <Smartphone className="size-3.5" /> },
  ];

  return (
    <div
      data-studio-viewport-bar=""
      className="glass-card pointer-events-auto flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-1)]/92 px-2 py-1 shadow-[0_6px_24px_-8px_rgba(0,0,0,0.28)]"
    >
      <BarBtn label={t("studio.undo")} onClick={s.undo} disabled={!canUndo} className="sm:hidden">
        <Undo2 className="rtl:-scale-x-100" />
      </BarBtn>
      <BarBtn label={t("studio.redo")} onClick={s.redo} disabled={!canRedo} className="sm:hidden">
        <Redo2 className="rtl:-scale-x-100" />
      </BarBtn>
      <Sep className="sm:hidden" />

      {/* Mobile/tablet quick tool toggle */}
      <div className="flex items-center gap-0.5 lg:hidden">
        {(
          [
            ["select", <MousePointer2 key="s" />, t("studio.tool.select")],
            ["move", <Move key="m" />, t("studio.tool.move")],
            ["pan", <Hand key="h" />, t("studio.tool.pan")],
          ] as [CanvasTool, React.ReactNode, string][]
        ).map(([tool, icon, label]) => (
          <BarBtn key={tool} active={canvasTool === tool} label={label} onClick={() => s.setCanvasTool(tool)}>
            {icon}
          </BarBtn>
        ))}
        <BarBtn active={snapGrid} label={t("studio.tool.snap")} onClick={() => s.setSnapGrid(!snapGrid)}>
          <Magnet />
        </BarBtn>
        <BarBtn active={showOutlines} label={t("studio.tool.outlines")} onClick={() => s.setShowOutlines(!showOutlines)}>
          <Scan />
        </BarBtn>
        <Sep />
      </div>

      {/* Sliding-pill Breakpoint Switcher */}
      <Tabs value={bp} onValueChange={(v) => s.setBreakpoint(v as Breakpoint)}>
        <TabsList aria-label="Breakpoint" className="[&_[role=tab]]:min-h-6 [&_[role=tab]]:px-2 [&_[role=tab]]:py-0.5">
          {devices.map((d) => (
            <TabsTrigger key={d.bp} value={d.bp} title={t(`studio.bp.${d.bp}`)} aria-label={t(`studio.bp.${d.bp}`)}>
              {d.icon}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {bp !== "base" ? (
        <GlassButton
          variant="pill"
          size="xs"
          active={responsiveOverride}
          onClick={() => s.setResponsiveOverride(!responsiveOverride)}
          title={t("studio.bpScopeHint")}
          aria-label={t("studio.bpScopeHint")}
        >
          {responsiveOverride ? t("studio.bpScopeThis", { bp: t(`studio.bp.${bp}`) }) : t("studio.bpScopeAll")}
        </GlassButton>
      ) : null}

      <Sep />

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
        className="h-7 min-w-[44px] shrink-0 rounded-full px-1.5 text-center text-[11.5px] font-medium tabular-nums text-foreground transition-colors hover:bg-[var(--hx-hover)]"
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
      >
        <Maximize className="size-3.5" />
      </GlassButton>
      {has21stNodes ? (
        <>
          <Sep />
          <GlassButton
            variant="pill"
            size="xs"
            active={interactiveCanvas}
            onClick={() => s.setInteractiveCanvas(!interactiveCanvas)}
            title="Toggle live interaction with 21st.dev components on the canvas"
          >
            <MousePointer className="size-3" />
            <span>{interactiveCanvas ? "Interactive" : "Edit"}</span>
          </GlassButton>
        </>
      ) : null}
    </div>
  );
}
