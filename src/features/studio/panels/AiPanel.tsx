import { ArrowUp, Bot, Check, Eye, RotateCcw, Square, X } from "lucide-react";
import * as React from "react";
import { GlassButton } from "@/components/ui/glass-button";
import { applyAiPatch, buildAiContext, extractJson, parseAiPatch, STUDIO_AI_SYSTEM_PROMPT, type AiScope } from "../engine/aiPatch";
import { getDef } from "../engine/registry";
import { defaultModelChoice, runStudioCompletion, selectionFromComposerId } from "../ai/client";
import { useStudioT } from "../i18n";
import { useStudioStore } from "../state/store";
import { SelectInput, SmallButton } from "../ui/controls";
import { Switch } from "@/components/ui/switch";
import { buildComposerModels } from "@/features/chat/modelOptions";
import { translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useAllModels, useAllProviders } from "@/stores/catalog";
import { buildCombinedRouters, useRoutersStore } from "@/stores/routers";
import { useSettingsStore } from "@/stores/settings";

const MODEL_KEY = "openharnex.studio.aiModel";
const MAX_CONTEXT_CHARS = 80_000;

export function AiPanel() {
  const t = useStudioT();
  const lang = useSettingsStore((s) => s.settings.lang);
  const providers = useAllProviders();
  const models = useAllModels();
  const publicRouters = useRoutersStore((s) => s.publicRouters);
  const localRouters = useRoutersStore((s) => s.localRouters);
  const routers = React.useMemo(() => buildCombinedRouters(publicRouters, localRouters, providers, models), [publicRouters, localRouters, providers, models]);
  const options = React.useMemo(() => buildComposerModels(providers, models, routers, lang), [providers, models, routers, lang]);
  const [modelId, setModelId] = React.useState(() => {
    try {
      return localStorage.getItem(MODEL_KEY) ?? defaultModelChoice()?.modelId ?? "";
    } catch {
      return defaultModelChoice()?.modelId ?? "";
    }
  });
  const effectiveModel = options.some((o) => o.id === modelId && !o.disabled) ? modelId : (options.find((o) => !o.disabled)?.id ?? "");

  const selection = useStudioStore((s) => s.selection);
  const doc = useStudioStore((s) => s.doc);
  const draft = useStudioStore((s) => s.aiDraft);
  const history = useStudioStore((s) => s.aiHistory);
  const bp = useStudioStore((s) => s.breakpoint);
  const rootIds = selection.length ? selection : [doc.rootId];
  const first = doc.nodes[rootIds[0]!];
  const emptyContainer = rootIds.length === 1 && !!first && !!getDef(first.type)?.container && first.children.length === 0;
  const [allowStructure, setAllowStructure] = React.useState(false);
  const structure = allowStructure || emptyContainer;
  const [instruction, setInstruction] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [progress, setProgress] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => () => abortRef.current?.abort(), []);

  const run = async (text: string) => {
    const prompt = text.trim();
    if (!prompt || busy) return;
    setError(null);
    const state = useStudioStore.getState();
    const scope: AiScope = { rootIds: rootIds.filter((id) => state.doc.nodes[id]), allowStructure: structure };
    const effectiveBp = state.responsiveOverride ? bp : "base";
    const context = buildAiContext(state.doc, scope, effectiveBp);
    const contextJson = JSON.stringify(context);
    if (contextJson.length > MAX_CONTEXT_CHARS) {
      setError(t("studio.ai.invalid", { reason: "selection is too large — select a smaller element" }));
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setProgress(0);
    try {
      const reply = await runStudioCompletion({
        choice: selectionFromComposerId(effectiveModel, models),
        system: STUDIO_AI_SYSTEM_PROMPT,
        user: `Context:\n${contextJson}\n\nInstruction: ${prompt}`,
        signal: controller.signal,
        onDelta: (full) => setProgress(full.length),
      });
      const patch = parseAiPatch(extractJson(reply));
      const base = useStudioStore.getState().doc;
      const result = applyAiPatch(base, patch, scope);
      useStudioStore.getState().setAiDraft({
        before: base,
        after: result.doc,
        patch,
        scope,
        touched: result.touched,
        instruction: prompt,
        showBefore: false,
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = err instanceof Error ? err.message : String(err);
      const localized = message.startsWith("studio.") ? t(message) : message.startsWith("error.") ? translate(lang, message) : message;
      setError(t("studio.ai.invalid", { reason: localized }));
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  const suggestions = [
    ...(emptyContainer ? [t("studio.ai.fillSection")] : []),
    t("studio.ai.suggest1"),
    t("studio.ai.suggest2"),
    t("studio.ai.suggest3"),
    t("studio.ai.suggest4"),
  ];

  return (
    <div className="space-y-3 p-3">
      <div className="flex items-center gap-2">
        <span className="grid size-7 place-items-center rounded-[9px] bg-[var(--primary-soft)] text-[var(--primary)]">
          <Bot className="size-4" />
        </span>
        <h3 className="text-[13px] font-semibold">{t("studio.ai.title")}</h3>
      </div>

      <label className="block space-y-1">
        <span className="text-[11.5px] text-[var(--muted-foreground)]">{t("studio.ai.model")}</span>
        <SelectInput
          value={effectiveModel}
          ariaLabel={t("studio.ai.model")}
          options={options.filter((o) => !o.disabled).map((o) => ({ value: o.id, label: o.note ? `${o.label} · ${o.note}` : o.label }))}
          onChange={(v) => {
            setModelId(v);
            try {
              localStorage.setItem(MODEL_KEY, v);
            } catch {
              // ignore
            }
          }}
        />
      </label>

      <div className="rounded-[10px] border border-[var(--border)] bg-[var(--surface-2)]/60 p-2 text-[11.5px]">
        <div className="font-medium text-foreground">{t("studio.ai.scope")}</div>
        <div className="text-[var(--muted-foreground)]">
          {selection.length ? t("studio.ai.scopeSelection", { n: selection.length }) : t("studio.ai.scopePage")}
          {selection.length ? ` — ${selection.map((id) => doc.nodes[id]?.name).filter(Boolean).slice(0, 3).join(", ")}` : ""}
        </div>
        <label className="mt-2 flex items-center justify-between gap-2 text-[var(--muted-foreground)]">
          {t("studio.ai.structure")}
          <Switch checked={structure} disabled={emptyContainer} onCheckedChange={setAllowStructure} />
        </label>
      </div>

      <textarea
        value={instruction}
        onChange={(e) => setInstruction(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void run(instruction);
          }
        }}
        rows={4}
        disabled={busy || !!draft}
        placeholder={t("studio.ai.placeholder")}
        aria-label={t("studio.ai.title")}
        className="block w-full resize-y rounded-[12px] border border-[var(--border)] bg-[var(--surface-1)] p-2.5 text-[12.5px] leading-snug outline-none placeholder:text-[var(--faint)] focus:border-[var(--primary)] disabled:opacity-60"
      />
      <div className="flex flex-wrap gap-1">
        {suggestions.map((s) => (
          <button
            key={s}
            type="button"
            disabled={busy || !!draft}
            onClick={() => {
              setInstruction(s);
              void run(s);
            }}
            className="rounded-full border border-[var(--border)] bg-[var(--surface-1)] px-2.5 py-1 text-[11px] text-[var(--muted-foreground)] transition-colors hover:border-[var(--primary)] hover:text-[var(--primary)] disabled:opacity-50"
          >
            {s}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-2">
        {busy ? (
          <GlassButton variant="pill" size="sm" onClick={() => abortRef.current?.abort()}>
            <Square className="size-3" /> {t("studio.ai.stop")}
          </GlassButton>
        ) : (
          <GlassButton variant="pill" size="sm" active disabled={!instruction.trim() || !!draft || !effectiveModel} onClick={() => void run(instruction)}>
            <ArrowUp className="size-3.5" /> {t("studio.ai.generate")}
          </GlassButton>
        )}
        {busy ? (
          <span className="flex items-center gap-1.5 text-[11.5px] text-[var(--muted-foreground)]">
            <span className="size-3 animate-spin rounded-full border-2 border-[var(--primary)]/30 border-t-[var(--primary)]" />
            {t("studio.ai.generating")} {progress ? `· ${progress}` : ""}
          </span>
        ) : null}
      </div>
      {error ? <p className="rounded-[9px] bg-[var(--destructive-soft)] p-2 text-[11.5px] text-[var(--destructive)]">{error}</p> : null}

      {draft ? <AiDraftCard /> : null}

      {history.length ? (
        <div className="space-y-1.5 border-t border-[var(--border)] pt-3">
          <div className="text-[11.5px] font-semibold">{t("studio.ai.history")}</div>
          {history.map((entry, i) => (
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
      ) : null}
    </div>
  );
}

export function AiDraftCard({ floating = false }: { floating?: boolean }) {
  const t = useStudioT();
  const draft = useStudioStore((s) => s.aiDraft);
  if (!draft) return null;
  const store = useStudioStore.getState();
  return (
    <div
      className={cn(
        "space-y-2 rounded-[14px] border border-[color-mix(in_oklab,var(--success)_40%,var(--border))] p-3",
        floating ? "glass-card w-[360px] shadow-lg" : "bg-[var(--success-soft)]",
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
