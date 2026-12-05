// Harnex Studio — the state and the request flow behind "Edit with AI".
//
// This used to live inside the right-panel AI tab. It is a hook now so that the bottom dock (which is
// always mounted) owns it: closing the chat box never cancels a running generation, and what you typed
// is still there when you reopen it. The chat UI itself is shell/AiChat.tsx.

import * as React from "react";
import type { PromptComposerModel } from "@/components/ui/prompt-composer";
import { buildComposerModels } from "@/features/chat/modelOptions";
import { translate } from "@/lib/i18n";
import { useAllModels, useAllProviders } from "@/stores/catalog";
import { buildCombinedRouters, useRoutersStore } from "@/stores/routers";
import { useSettingsStore } from "@/stores/settings";
import { applyAiPatch, buildAiContext, extractJson, parseAiPatch, STUDIO_AI_SYSTEM_PROMPT, type AiScope } from "../engine/aiPatch";
import { getDef } from "../engine/registry";
import { useStudioT } from "../i18n";
import { useStudioStore, type AcceptedAiChange, type AiDraft } from "../state/store";
import { defaultModelChoice, runStudioCompletion, selectionFromComposerId } from "./client";

const MODEL_KEY = "openharnex.studio.aiModel";
const MAX_CONTEXT_CHARS = 80_000;

export interface StudioAi {
  options: PromptComposerModel[];
  /** The model that will actually be used (the saved choice, or the first usable one). */
  modelId: string;
  setModel: (id: string) => void;
  /** Short label of what the AI will edit: "Whole page", an element name, or "3 elements". */
  scopeLabel: string;
  hasSelection: boolean;
  /** Selected container with no children: the AI may fill it, so structure edits are always allowed. */
  emptyContainer: boolean;
  structure: boolean;
  setStructure: (allow: boolean) => void;
  instruction: string;
  setInstruction: (text: string) => void;
  busy: boolean;
  /** Characters received so far while the model is answering. */
  progress: number;
  error: string | null;
  clearError: () => void;
  draft: AiDraft | null;
  history: AcceptedAiChange[];
  suggestions: string[];
  run: (text: string) => Promise<void>;
  stop: () => void;
}

export function useStudioAi(): StudioAi {
  const t = useStudioT();
  const lang = useSettingsStore((s) => s.settings.lang);
  const providers = useAllProviders();
  const models = useAllModels();
  const publicRouters = useRoutersStore((s) => s.publicRouters);
  const localRouters = useRoutersStore((s) => s.localRouters);
  const routers = React.useMemo(() => buildCombinedRouters(publicRouters, localRouters, providers, models), [publicRouters, localRouters, providers, models]);
  const options = React.useMemo(() => buildComposerModels(providers, models, routers, lang), [providers, models, routers, lang]);
  const [savedModel, setSavedModel] = React.useState(() => {
    try {
      return localStorage.getItem(MODEL_KEY) ?? defaultModelChoice()?.modelId ?? "";
    } catch {
      return defaultModelChoice()?.modelId ?? "";
    }
  });
  const modelId = options.some((o) => o.id === savedModel && !o.disabled) ? savedModel : (options.find((o) => !o.disabled)?.id ?? "");
  const setModel = React.useCallback((id: string) => {
    setSavedModel(id);
    try {
      localStorage.setItem(MODEL_KEY, id);
    } catch {
      // ignore
    }
  }, []);

  const selection = useStudioStore((s) => s.selection);
  const doc = useStudioStore((s) => s.doc);
  const draft = useStudioStore((s) => s.aiDraft);
  const history = useStudioStore((s) => s.aiHistory);
  const bp = useStudioStore((s) => s.breakpoint);
  const rootIds = selection.length ? selection : [doc.rootId];
  const first = doc.nodes[rootIds[0]!];
  const emptyContainer = rootIds.length === 1 && !!first && !!getDef(first.type)?.container && first.children.length === 0;
  const [allowStructure, setStructure] = React.useState(false);
  const structure = allowStructure || emptyContainer;
  const [instruction, setInstruction] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [progress, setProgress] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => () => abortRef.current?.abort(), []);

  // A preview that is rejected (not accepted) hands its instruction back, to refine and send again.
  const lastDraft = React.useRef<AiDraft | null>(null);
  const lastHistory = React.useRef(history.length);
  React.useEffect(() => {
    if (!draft && lastDraft.current && history.length === lastHistory.current) {
      const text = lastDraft.current.instruction;
      setInstruction((cur) => cur || text);
    }
    lastDraft.current = draft;
    lastHistory.current = history.length;
  }, [draft, history.length]);

  const run = async (text: string) => {
    const prompt = text.trim();
    if (!prompt || busy) return;
    // The site's composer empties its box the moment it hands the text over. If the request does not end in a
    // preview (error, Stop, too large) the instruction goes back so it can be retried or tweaked — unless the user
    // has already typed something else. (Microtask: after the composer's own synchronous clear.)
    const restore = () => queueMicrotask(() => setInstruction((cur) => cur || prompt));
    setError(null);
    const state = useStudioStore.getState();
    const scope: AiScope = { rootIds: rootIds.filter((id) => state.doc.nodes[id]), allowStructure: structure };
    const effectiveBp = state.responsiveOverride ? bp : "base";
    const context = buildAiContext(state.doc, scope, effectiveBp);
    const contextJson = JSON.stringify(context);
    if (contextJson.length > MAX_CONTEXT_CHARS) {
      setError(t("studio.ai.invalid", { reason: "selection is too large — select a smaller element" }));
      restore();
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setProgress(0);
    try {
      const reply = await runStudioCompletion({
        choice: selectionFromComposerId(modelId, models),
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
      // The request is done and became a preview: the box is ready for the next idea.
      setInstruction("");
    } catch (err) {
      restore();
      if (controller.signal.aborted) return;
      const message = err instanceof Error ? err.message : String(err);
      const localized = message.startsWith("studio.") ? t(message) : message.startsWith("error.") ? translate(lang, message) : message;
      setError(t("studio.ai.invalid", { reason: localized }));
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  const scopeLabel =
    selection.length === 0
      ? t("studio.ai.scopeChipPage")
      : selection.length === 1
        ? (doc.nodes[selection[0]!]?.name ?? t("studio.ai.scopeChipMany", { n: 1 }))
        : t("studio.ai.scopeChipMany", { n: selection.length });

  const suggestions = [
    ...(emptyContainer ? [t("studio.ai.fillSection")] : []),
    t("studio.ai.suggest1"),
    t("studio.ai.suggest2"),
    t("studio.ai.suggest3"),
    t("studio.ai.suggest4"),
  ];

  return {
    options,
    modelId,
    setModel,
    scopeLabel,
    hasSelection: selection.length > 0,
    emptyContainer,
    structure,
    setStructure,
    instruction,
    setInstruction,
    busy,
    progress,
    error,
    clearError: () => setError(null),
    draft,
    history,
    suggestions,
    run,
    stop: () => abortRef.current?.abort(),
  };
}
