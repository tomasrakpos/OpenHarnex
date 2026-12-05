// The two halves of the AI chat box that the "AI" chip turns into (see BottomDock).
//
//   • AiComposer — the box itself: the site's own prompt composer (components/ui/prompt-composer), the same glass
//     box as the main chat with its animated example prompts, model menu and send/stop button, so "Edit with AI"
//     feels like the rest of the product. The × that turns the box back into the bar sits inside it.
//   • AiStatusZone — what floats above the box: the preview card (Accept / Reject / Show before), the generating /
//     error notes, the suggestion chips, the accepted-changes history and the scope label.
//
// The request flow lives in ai/useStudioAi (owned by the dock, so it survives closing the box).

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { History, ListTree, RotateCcw, X } from "lucide-react";
import * as React from "react";
import { GlassButton } from "@/components/ui/glass-button";
import PromptComposer from "@/components/ui/prompt-composer";
import { SORT_OPEN_EASE } from "@/lib/sortMenuMotion";
import { useStudioT } from "../i18n";
import { useStudioStore } from "../state/store";
import type { StudioAi } from "../ai/useStudioAi";
import { SmallButton } from "../ui/controls";
import { AiDraftCard } from "./AiDraftCard";

/** A status line that grows in and out smoothly instead of popping (the box is anchored to the bottom, so it rises). */
function Collapse({ children }: { children: React.ReactNode }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      initial={{ height: 0, opacity: 0, overflow: "hidden" }}
      animate={{ height: "auto", opacity: 1, transitionEnd: { overflow: "visible" } }}
      exit={{ height: 0, opacity: 0, overflow: "hidden" }}
      transition={{ duration: reduce ? 0 : 0.3, ease: SORT_OPEN_EASE }}
    >
      <div className="pb-2">{children}</div>
    </motion.div>
  );
}

/** Everything that floats above the box. It is anchored to the box's top edge by the dock. */
export function AiStatusZone({ ai, historyOpen }: { ai: StudioAi; historyOpen: boolean }) {
  const t = useStudioT();
  const reduce = useReducedMotion();
  const { draft, busy } = ai;
  const showSuggestions = !ai.instruction.trim() && !draft && !busy && !historyOpen;

  return (
    <div className="hx-ai-status pointer-events-none absolute inset-x-0 bottom-full flex flex-col pb-2">
      {/* Kept in one scrollable zone so a tall preview card never pushes the box off the screen. */}
      <div className="hx-scroll pointer-events-auto -mx-1 max-h-[min(40dvh,17rem)] overflow-y-auto px-1">
        <AnimatePresence initial={false}>
          {historyOpen ? (
            <Collapse key="history">
              <div className="glass-card space-y-1.5 rounded-[18px] p-2.5 shadow-md">
                <div className="px-0.5 text-[11.5px] font-semibold">{t("studio.ai.history")}</div>
                {ai.history.length === 0 ? <p className="px-0.5 text-[11.5px] text-[var(--muted-foreground)]">—</p> : null}
                {ai.history.map((entry, i) => (
                  <div key={entry.at} className="flex items-center gap-2 rounded-[9px] bg-[var(--surface-2)] px-2 py-1.5 text-[11.5px]">
                    <span className="min-w-0 flex-1 truncate" title={entry.summary}>
                      {entry.summary}
                    </span>
                    <SmallButton title={t("studio.ai.revert")} onClick={() => useStudioStore.getState().revertAiChange(i)}>
                      <RotateCcw className="size-3" /> {t("studio.ai.revert")}
                    </SmallButton>
                  </div>
                ))}
              </div>
            </Collapse>
          ) : null}

          {draft ? (
            <Collapse key="draft">
              <AiDraftCard floating className="w-full" />
            </Collapse>
          ) : null}

          {ai.error ? (
            <Collapse key="error">
              <div role="alert" className="flex items-start gap-2 rounded-[14px] border border-[var(--destructive)]/30 bg-[var(--destructive-soft)] px-3 py-2 text-[11.5px] text-[var(--destructive)] shadow-md">
                <span className="min-w-0 flex-1">{ai.error}</span>
                <button type="button" onClick={ai.clearError} aria-label={t("studio.ai.reject")} className="grid size-5 shrink-0 place-items-center rounded-full hover:bg-[var(--destructive)]/10">
                  <X className="size-3" />
                </button>
              </div>
            </Collapse>
          ) : null}

          {busy ? (
            <Collapse key="busy">
              <div role="status" className="glass-card inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[12px] text-[var(--muted-foreground)] shadow-md">
                <span className="size-3 animate-spin rounded-full border-2 border-[var(--primary)]/30 border-t-[var(--primary)]" />
                {t("studio.ai.generating")}
                {ai.progress ? <span className="tabular-nums opacity-70">· {ai.progress}</span> : null}
              </div>
            </Collapse>
          ) : null}

          {showSuggestions ? (
            <Collapse key="suggestions">
              <div role="group" aria-label={t("studio.ai.suggestions")} className="flex gap-1.5 overflow-x-auto pb-0.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {ai.suggestions.map((text, i) => (
                  <motion.button
                    key={text}
                    type="button"
                    initial={{ opacity: 0, y: reduce ? 0 : 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: reduce ? 0 : 0.38, delay: reduce ? 0 : 0.16 + i * 0.05, ease: SORT_OPEN_EASE }}
                    onClick={() => {
                      ai.setInstruction(text);
                      void ai.run(text);
                    }}
                    className="glass-card shrink-0 rounded-full px-3 py-1.5 text-[12px] text-[var(--muted-foreground)] shadow-sm transition-colors hover:border-[var(--primary)] hover:text-[var(--primary)] active:scale-[0.97]"
                  >
                    {text}
                  </motion.button>
                ))}
              </div>
            </Collapse>
          ) : null}
        </AnimatePresence>
      </div>

      {/* what the AI will edit, always one glance away */}
      <div className="pointer-events-none flex">
        <span data-studio-ai-scope="" className="glass-card max-w-full truncate rounded-full px-2.5 py-1 text-[11.5px] text-[var(--muted-foreground)] shadow-sm">
          {ai.scopeLabel}
        </span>
      </div>
    </div>
  );
}

/** The box itself: the site's prompt composer, with the × that closes it at the start of its toolbar. */
export function AiComposer({
  ai,
  historyOpen,
  onToggleHistory,
  onClose,
  focusSignal,
}: {
  ai: StudioAi;
  historyOpen: boolean;
  onToggleHistory: () => void;
  onClose: () => void;
  focusSignal: number;
}) {
  const t = useStudioT();
  const { draft, busy } = ai;

  return (
    <PromptComposer
      alwaysExpanded
      hideAttach
      slashCommands={[]}
      prompts={draft ? [t("studio.ai.pendingDraft")] : ai.suggestions}
      placeholder={draft ? t("studio.ai.pendingDraft") : t("studio.ai.placeholderShort")}
      models={ai.options}
      modelId={ai.modelId}
      onModelChange={ai.setModel}
      value={ai.instruction}
      onChange={ai.setInstruction}
      streaming={busy}
      onStop={ai.stop}
      stopLabel={t("studio.ai.stop")}
      disabled={!!draft}
      focusSignal={focusSignal}
      leadingActions={
        <GlassButton variant="icon" data-studio-ai-close="" aria-label={t("studio.ai.close")} title={t("studio.ai.close")} onClick={onClose}>
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
        </GlassButton>
      }
      trailingActions={
        <>
          {ai.history.length > 0 ? (
            <GlassButton
              variant="icon"
              aria-label={t("studio.ai.history")}
              aria-pressed={historyOpen}
              title={t("studio.ai.history")}
              active={historyOpen}
              onClick={onToggleHistory}
            >
              <History size={14} strokeWidth={1.75} aria-hidden="true" />
            </GlassButton>
          ) : null}
          <GlassButton
            variant="icon"
            aria-label={t("studio.ai.structure")}
            aria-pressed={ai.structure}
            title={t("studio.ai.structure")}
            active={ai.structure}
            disabled={ai.emptyContainer || !!draft}
            onClick={() => ai.setStructure(!ai.structure)}
          >
            <ListTree size={14} strokeWidth={1.75} aria-hidden="true" />
          </GlassButton>
        </>
      }
      labels={{ form: t("studio.ai.title"), input: t("studio.ai.title"), send: t("studio.ai.generate"), model: t("studio.ai.model") }}
      onSubmit={({ prompt }) => void ai.run(prompt)}
    />
  );
}
