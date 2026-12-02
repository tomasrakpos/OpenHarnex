// Floating canvas bar (bottom-center): breakpoint switcher + zoom controls.
// Always visible — on phones it also carries undo/redo, which the compact
// header hides.

import { Maximize, Minus, Monitor, Plus, Redo2, Smartphone, Tablet, Undo2 } from "lucide-react";
import * as React from "react";
import type { Breakpoint } from "../engine/types";
import { useStudioT } from "../i18n";
import { useStudioStore } from "../state/store";
import { stepZoom, ZOOM_STEPS } from "./Toolbar";
import { cn } from "@/lib/utils";

function BarBtn({
  label,
  onClick,
  disabled,
  active,
  className,
  children,
  role,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  className?: string;
  children: React.ReactNode;
  role?: "radio";
}) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={role === "radio" ? !!active : undefined}
      aria-pressed={role ? undefined : active}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "grid size-8 shrink-0 place-items-center rounded-[8px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--hx-hover)] hover:text-foreground disabled:pointer-events-none disabled:opacity-35 [&_svg]:size-[15px]",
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
  const zoom = useStudioStore((s) => s.zoom);
  const autoFit = useStudioStore((s) => s.autoFit);
  const canUndo = useStudioStore((s) => s.past.length > 0 && !s.aiDraft);
  const canRedo = useStudioStore((s) => s.future.length > 0 && !s.aiDraft);
  const s = useStudioStore.getState();
  const devices: { bp: Breakpoint; icon: React.ReactNode }[] = [
    { bp: "base", icon: <Monitor /> },
    { bp: "tablet", icon: <Tablet /> },
    { bp: "mobile", icon: <Smartphone /> },
  ];

  return (
    <div
      data-studio-viewport-bar=""
      className="pointer-events-auto flex items-center gap-0.5 rounded-[12px] border border-[var(--border)] bg-[var(--surface-1)] p-1 shadow-[0_1px_2px_rgba(0,0,0,0.06),0_8px_24px_-12px_rgba(0,0,0,0.25)]"
    >
      <BarBtn label={t("studio.undo")} onClick={s.undo} disabled={!canUndo} className="sm:hidden">
        <Undo2 className="rtl:-scale-x-100" />
      </BarBtn>
      <BarBtn label={t("studio.redo")} onClick={s.redo} disabled={!canRedo} className="sm:hidden">
        <Redo2 className="rtl:-scale-x-100" />
      </BarBtn>
      <Sep className="sm:hidden" />
      <div className="flex items-center gap-0.5" role="radiogroup" aria-label="Breakpoint">
        {devices.map((d) => (
          <BarBtn key={d.bp} role="radio" label={t(`studio.bp.${d.bp}`)} active={bp === d.bp} onClick={() => s.setBreakpoint(d.bp)}>
            {d.icon}
          </BarBtn>
        ))}
      </div>
      <Sep />
      <BarBtn label={`${t("studio.zoomOut")} (⌘−)`} onClick={() => stepZoom(-1)} disabled={zoom <= ZOOM_STEPS[0]! + 0.001}>
        <Minus />
      </BarBtn>
      <button
        type="button"
        onClick={() => s.setZoom(1)}
        title={`${t("studio.zoomReset")} (100%)`}
        aria-label={`${t("studio.zoomReset")} (100%)`}
        className="h-8 w-12 shrink-0 rounded-[8px] text-center text-[12px] font-medium tabular-nums text-foreground transition-colors hover:bg-[var(--hx-hover)]"
      >
        {Math.round(zoom * 100)}%
      </button>
      <BarBtn label={`${t("studio.zoomIn")} (⌘+)`} onClick={() => stepZoom(1)} disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]! - 0.001}>
        <Plus />
      </BarBtn>
      <BarBtn label={`${t("studio.zoomFit")} (⌘0)`} onClick={onFit} active={autoFit}>
        <Maximize />
      </BarBtn>
    </div>
  );
}
