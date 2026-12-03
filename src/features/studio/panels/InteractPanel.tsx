import * as React from "react";
import type { StudioNode } from "../engine/types";
import { useStudioT } from "../i18n";
import { useStudioStore } from "../state/store";
import { Section } from "../ui/controls";
import { AnimationSection } from "./AnimationSection";
import { StatePicker } from "./StatePicker";

export function InteractPanel() {
  const t = useStudioT();
  const selection = useStudioStore((s) => s.selection);
  const doc = useStudioStore((s) => s.doc);
  const node: StudioNode | undefined = selection.length === 1 ? doc.nodes[selection[0]!] : undefined;

  return (
    <div>
      <Section title={t("studio.sec.states")}>
        <p className="text-[11.5px] leading-snug text-[var(--muted-foreground)]">{t("studio.states.hint")}</p>
        <StatePicker node={node} />
      </Section>
      {node ? (
        <AnimationSection key={node.id} nodeId={node.id} animation={node.animation} hasChildren={node.children.length > 0} />
      ) : (
        <p className="px-4 py-6 text-center text-[12px] text-[var(--muted-foreground)]">{t("studio.noSelection")}</p>
      )}
    </div>
  );
}
