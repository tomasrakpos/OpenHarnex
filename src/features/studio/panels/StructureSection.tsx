// Component Structure — nested selection inside the inspector: breadcrumb
// path, parent navigation, and direct-children management (select, lock,
// hide, reorder, delete) without leaving the Design tab.

import { ArrowDown, ArrowUp, ChevronRight, Eye, EyeOff, Lock, LockOpen, Trash2, Undo2 } from "lucide-react";
import * as React from "react";
import { updateNode } from "../engine/document";
import { getDef } from "../engine/registry";
import type { StudioNode } from "../engine/types";
import { useStudioT } from "../i18n";
import { useStudioStore } from "../state/store";
import { Section } from "../ui/controls";
import { accessibleName, breadcrumbPath } from "./inspectorHelpers";
import { LucideByName } from "./LibraryPanel";
import { cn } from "@/lib/utils";

export function StructureSection({ node }: { node: StudioNode }) {
  const t = useStudioT();
  const doc = useStudioStore((s) => s.doc);
  const select = useStudioStore((s) => s.select);
  const setHover = useStudioStore((s) => s.setHover);
  const commit = useStudioStore((s) => s.commit);

  const crumbs = React.useMemo(() => breadcrumbPath(doc, node.id), [doc, node.id]);
  const children = node.children.map((id) => doc.nodes[id]).filter((c): c is StudioNode => !!c);
  const isRoot = node.id === doc.rootId;

  const btn =
    "grid size-6 shrink-0 place-items-center rounded-[7px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--hx-hover)] hover:text-foreground";

  return (
    <Section title={t("studio.sec.structure")} keywords={["structure", "children", "nested", "breadcrumb", "hierarchy", "group"]}>
      {/* Breadcrumb path */}
      {!isRoot ? (
        <div className="flex flex-wrap items-center gap-0.5 text-[11px]" aria-label={t("studio.structure.path")}>
          {crumbs.map((crumb, i) => (
            <React.Fragment key={crumb.id}>
              {i > 0 ? <ChevronRight className="size-3 shrink-0 text-[var(--faint)]" aria-hidden="true" /> : null}
              {i === crumbs.length - 1 ? (
                <span className="max-w-[140px] truncate rounded-[6px] bg-[var(--primary-soft)] px-1.5 py-0.5 font-semibold text-[var(--primary)]" aria-current="page">
                  {crumb.name}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => select([crumb.id], "replace")}
                  onMouseEnter={() => setHover(crumb.id)}
                  onMouseLeave={() => setHover(null)}
                  className="max-w-[110px] truncate rounded-[6px] px-1.5 py-0.5 text-[var(--muted-foreground)] transition-colors hover:bg-[var(--hx-hover)] hover:text-foreground"
                >
                  {crumb.name}
                </button>
              )}
            </React.Fragment>
          ))}
        </div>
      ) : null}

      {!isRoot ? (
        <button
          type="button"
          onClick={() => useStudioStore.getState().selectParent()}
          className="flex w-full items-center gap-1.5 rounded-[9px] border border-[var(--border)] px-2 py-1.5 text-[11.5px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--hx-hover)] hover:text-foreground"
        >
          <Undo2 className="size-3.5" />
          {t("studio.structure.selectParent")}
          <span className="ms-auto font-mono text-[10px]">{doc.nodes[node.parent!]?.name}</span>
        </button>
      ) : null}

      {/* Direct children */}
      <div className="space-y-1">
        <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted-foreground)]">{t("studio.structure.children")}</span>
        {children.length === 0 ? (
          <p className="text-[11.5px] leading-snug text-[var(--muted-foreground)]">{t("studio.structure.empty")}</p>
        ) : (
          children.map((child, index) => {
            const def = getDef(child.type);
            const name = accessibleName(doc, child);
            return (
              <div
                key={child.id}
                className="group flex items-center gap-1 rounded-[9px] border border-[var(--border)] bg-[var(--surface-2)]/40 px-1.5 py-1 transition-colors hover:border-[var(--primary)]/40"
                onMouseEnter={() => setHover(child.id)}
                onMouseLeave={() => setHover(null)}
              >
                <LucideByName name={def?.icon ?? "Box"} className="size-3.5 shrink-0 text-[var(--muted-foreground)]" />
                <button
                  type="button"
                  onClick={() => select([child.id], "replace")}
                  className="min-w-0 flex-1 truncate text-start text-[11.5px] font-medium text-foreground hover:text-[var(--primary)]"
                  title={`${def?.label ?? child.type} · ${name}`}
                >
                  {name}
                </button>
                <span className="shrink-0 rounded-full bg-[var(--surface-2)] px-1.5 font-mono text-[9px] text-[var(--faint)]">{child.type}</span>
                <button type="button" className={btn} title={child.locked ? t("studio.structure.unlock") : t("studio.structure.lock")} aria-label={t("studio.structure.lock")} onClick={() => commit((d) => updateNode(d, child.id, { locked: !child.locked }))}>
                  {child.locked ? <Lock className="size-3 text-[var(--warning)]" /> : <LockOpen className="size-3" />}
                </button>
                <button type="button" className={btn} title={child.hidden ? t("studio.layers.show") : t("studio.layers.hide")} aria-label={t("studio.layers.hide")} onClick={() => commit((d) => updateNode(d, child.id, { hidden: !child.hidden }))}>
                  {child.hidden ? <EyeOff className="size-3 text-[var(--warning)]" /> : <Eye className="size-3" />}
                </button>
                {children.length > 1 && index > 0 ? (
                  <button type="button" className={cn(btn, "hidden group-hover:grid")} title={t("studio.tool.moveUp")} aria-label={t("studio.tool.moveUp")} onClick={() => { select([child.id], "replace"); useStudioStore.getState().reorderSelection("up"); }}>
                    <ArrowUp className="size-3" />
                  </button>
                ) : null}
                {index < children.length - 1 ? (
                  <button type="button" className={cn(btn, "hidden group-hover:grid")} title={t("studio.tool.moveDown")} aria-label={t("studio.tool.moveDown")} onClick={() => { select([child.id], "replace"); useStudioStore.getState().reorderSelection("down"); }}>
                    <ArrowDown className="size-3" />
                  </button>
                ) : null}
                <button type="button" className={cn(btn, "hidden hover:text-[var(--destructive)] group-hover:grid")} title={t("studio.ctx.delete")} aria-label={t("studio.ctx.delete")} onClick={() => { select([child.id], "replace"); useStudioStore.getState().removeSelection(); }}>
                  <Trash2 className="size-3" />
                </button>
              </div>
            );
          })
        )}
      </div>
      <p className="text-[10.5px] leading-snug text-[var(--faint)]">{t("studio.structure.hint")}</p>
    </Section>
  );
}
