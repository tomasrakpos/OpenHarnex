// Shared component-state switcher. The active `editState` scopes every style
// control in the inspector, and the canvas previews the state via
// data-hs-state; export emits real pseudo/attribute selectors.

import * as React from "react";
import { STYLE_STATES, type StyleState } from "../engine/types";
import { useStudioT } from "../i18n";
import { useStudioStore } from "../state/store";
import { cn } from "@/lib/utils";
import type { StudioNode } from "../engine/types";

export function StatePicker({ node }: { node?: StudioNode }) {
  const t = useStudioT();
  const editState = useStudioStore((s) => s.editState);
  return (
    <div className="grid grid-cols-3 gap-1">
      {STYLE_STATES.map((state) => {
        const count = node ? Object.values(node.styles).reduce((sum, states) => sum + Object.keys(states?.[state as StyleState] ?? {}).length, 0) : 0;
        return (
          <button
            key={state}
            type="button"
            aria-pressed={editState === state}
            onClick={() => {
              const store = useStudioStore.getState();
              store.setEditState(state);
              if (state !== "default") store.setRightTab("design");
            }}
            className={cn(
              "flex h-8 min-w-0 items-center justify-center gap-1 rounded-[9px] border px-1 text-[11.5px] font-medium transition-colors",
              editState === state
                ? "border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary)]"
                : "border-[var(--border)] bg-[var(--surface-1)] text-[var(--muted-foreground)] hover:bg-[var(--hx-hover)] hover:text-foreground",
            )}
          >
            <span className="truncate">{t(`studio.state.${state}`)}</span>
            {count && state !== "default" ? <span className="rounded-full bg-[var(--primary)] px-1 text-[9.5px] text-white">{count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
