// The "Previewing AI change" card: Accept / Reject / Show before. It floats above the bottom bar while the AI
// chat is closed, and sits inside the chat box while it is open (see StudioWorkspace and shell/AiChat).
import { Check, Eye, X } from "lucide-react";
import { GlassButton } from "@/components/ui/glass-button";
import { cn } from "@/lib/utils";
import { useStudioT } from "../i18n";
import { useStudioStore } from "../state/store";
import { SmallButton } from "../ui/controls";

export function AiDraftCard({ floating = false, className }: { floating?: boolean; className?: string }) {
  const t = useStudioT();
  const draft = useStudioStore((s) => s.aiDraft);
  if (!draft) return null;
  const store = useStudioStore.getState();
  return (
    <div
      className={cn(
        "space-y-2 rounded-[14px] border border-[color-mix(in_oklab,var(--success)_40%,var(--border))] p-3",
        floating ? "glass-card w-[360px] max-w-full shadow-lg" : "bg-[var(--success-soft)]",
        className,
      )}
      role="region"
      aria-label={t("studio.ai.title")}
    >
      <div className="text-[12px] font-semibold text-foreground">{t("studio.ai.previewing", { n: draft.patch.operations.length })}</div>
      {draft.patch.summary ? <p className="text-[11.5px] text-[var(--muted-foreground)]">{draft.patch.summary}</p> : null}
      {!floating ? (
        <details className="text-[11px]">
          <summary className="cursor-pointer text-[var(--muted-foreground)]">{t("studio.ai.ops")}</summary>
          <ul className="mt-1 max-h-40 space-y-0.5 overflow-auto font-mono text-[10.5px] text-[var(--muted-foreground)]">
            {draft.patch.operations.map((op, i) => (
              <li key={i} className="truncate">
                {op.op} {"id" in op ? draft.before.nodes[op.id]?.name ?? op.id : ""}{" "}
                {op.op === "setStyles" ? Object.keys(op.styles).join(", ") : op.op === "setProps" ? Object.keys(op.props).join(", ") : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        <GlassButton variant="pill" size="xs" active onClick={() => store.acceptAiDraft()}>
          <Check className="size-3.5" /> {t("studio.ai.accept")}
        </GlassButton>
        <SmallButton onClick={() => store.setAiDraft(null)}>
          <X className="size-3.5" /> {t("studio.ai.reject")}
        </SmallButton>
        <SmallButton active={draft.showBefore} onClick={() => store.toggleAiCompare()}>
          <Eye className="size-3.5" /> {draft.showBefore ? t("studio.ai.compareAfter") : t("studio.ai.compare")}
        </SmallButton>
      </div>
    </div>
  );
}
