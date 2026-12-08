// chat feature: ThreadComposer; change its UI/flow here and keep related state/API calls in sync.
import { Coins, Lock } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import PromptComposer from "@/components/ui/prompt-composer";
import { buildComposerModels, resolveComposerModelId } from "@/features/chat/modelOptions";
import { IntelligencePicker } from "@/features/chat/IntelligencePicker";
import { StudioEntryButton } from "@/features/studio/StudioEntryButton";
import { useT } from "@/lib/i18n";
import type { ChatParams } from "@/lib/types";
import { useAuthStore } from "@/stores/auth";
import { activeThread, resolveTarget, useChatsStore } from "@/stores/chats";
import { useAllModels, useAllProviders } from "@/stores/catalog";
import { buildCombinedRouters, isRouterSelectionId, useRoutersStore } from "@/stores/routers";
import { useSettingsStore } from "@/stores/settings";
import { presetsToCommands, SLASH_BUILTINS } from "@/lib/slashCommands";
import { useUiStore } from "@/stores/ui";

/** The glass composer used once a conversation has at least one message. */
export function ThreadComposer() {
  const t = useT();
  const lang = useSettingsStore((s) => s.settings.lang);
  const chats = useChatsStore((s) => s.chats);
  const messages = useChatsStore((s) => s.messages);
  const attachments = useChatsStore((s) => s.attachments);
  const activeChatId = useChatsStore((s) => s.activeChatId);
  const streaming = useChatsStore((s) => s.streaming);
  const send = useChatsStore((s) => s.send);
  const stop = useChatsStore((s) => s.stop);
  const addFiles = useChatsStore((s) => s.addFiles);
  const removeAttachment = useChatsStore((s) => s.removeAttachment);
  const setChatModel = useChatsStore((s) => s.setChatModel);
  const setParams = useChatsStore((s) => s.setParams);
  const providers = useAllProviders();
  const models = useAllModels();
  const publicRouters = useRoutersStore((s) => s.publicRouters);
  const localRouters = useRoutersStore((s) => s.localRouters);
  const combinedRouters = React.useMemo(
    () => buildCombinedRouters(publicRouters, localRouters, providers, models),
    [publicRouters, localRouters, providers, models],
  );
  const focusSignal = useUiStore((s) => s.focusComposer);
  const setAuthGateOpen = useUiStore((s) => s.setAuthGateOpen);
  const signedIn = useAuthStore((s) => s.signedIn);
  // Same rule as the empty state: a returning account whose credits are still in
  // flight must not be shown the "sign in to unlock" bar.
  const accountPending = useAuthStore((s) => s.profileLoading && !s.profile && (s.signedIn || Boolean(s.user)));
  const systemPresets = useSettingsStore((s) => s.settings.systemPresets);
  const slashCommands = React.useMemo(
    () => [...presetsToCommands(systemPresets), ...SLASH_BUILTINS],
    [systemPresets],
  );

  const chat = chats.find((c) => c.id === activeChatId) ?? null;
  const resolved = chat ? resolveTarget(chat) : null;
  const model = resolved && "model" in resolved ? resolved.model : undefined;

  const [text, setText] = React.useState("");
  const [busyFiles, setBusyFiles] = React.useState(false);

  const modelOptions = React.useMemo(
    () => (signedIn ? buildComposerModels(providers, models, combinedRouters, lang) : []),
    [signedIn, providers, models, combinedRouters, lang],
  );

  const selectedModelId = React.useMemo(
    () => resolveComposerModelId(modelOptions, models, chat?.modelId ?? ""),
    [chat, modelOptions, models],
  );

  const referenced = React.useMemo(() => new Set(messages.flatMap((m) => m.attachments)), [messages]);
  const pending = attachments.filter((attachment) => !referenced.has(attachment.id));

  const handleFiles = async (files: File[]) => {
    if (files.length === 0) return;
    if (files.length > 6) toast.error(t("attach.limit", { n: 6, mb: 25 }));
    setBusyFiles(true);
    try {
      const result = await addFiles(files.slice(0, 6));
      for (const warning of result.errors) {
        if (warning.startsWith("attach.videoFrames:")) {
          toast.info(t("attach.videoFrames", { count: warning.split(":")[1] ?? "6" }));
        } else if (warning.startsWith("attach.")) {
          toast.error(t(warning));
        } else {
          toast.error(warning);
        }
      }
    } finally {
      setBusyFiles(false);
    }
  };

  const handleModelChange = (modelId: string) => {
    if (isRouterSelectionId(modelId)) {
      void setChatModel("router", modelId);
      return;
    }
    const row = models.find((model) => model.id === modelId);
    if (row) void setChatModel(row.providerId, row.id);
  };

  const handleSubmit = async ({ prompt, modelId }: { prompt: string; modelId: string }) => {
    if (!useAuthStore.getState().signedIn) {
      setAuthGateOpen(true);
      return;
    }
    if (isRouterSelectionId(modelId)) {
      const router = combinedRouters.find((r) => r.selectionId === modelId);
      if (!router || router.activeMemberCount === 0) return;
      if (chat && (chat.providerId !== "router" || chat.modelId !== router.selectionId)) {
        await setChatModel("router", router.selectionId);
      }
      await send(prompt);
      return;
    }
    const row = models.find((model) => model.id === modelId);
    if (!row) return;
    if (chat && (chat.providerId !== row.providerId || chat.modelId !== row.id)) {
      await setChatModel(row.providerId, row.id);
    }
    await send(prompt);
  };

  const updateParams = (patch: Partial<ChatParams>) => {
    void setParams(patch);
  };

  const trailingActions = <StudioEntryButton />;

  const modelLeading = model?.capabilities.includes("reasoning") ? (
    <IntelligencePicker
      value={chat?.params.reasoningEffort}
      onChange={(value) => updateParams({ reasoningEffort: value })}
    />
  ) : null;

  if (!signedIn && !accountPending) {
    return (
      <div className="relative z-10 mx-auto max-w-[920px] px-3 pb-3 pt-1 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-[var(--border)] bg-[var(--surface-glass)] px-4 py-3 shadow-sm backdrop-blur-xl">
          <div className="flex items-center gap-2.5 text-[12.5px]">
            <Lock className="size-4 shrink-0 text-[var(--primary)]" />
            <span className="text-[var(--muted-foreground)]">{t("auth.signInToUnlockDesc")}</span>
          </div>
          <Button size="sm" onClick={() => setAuthGateOpen(true)}>
            <Coins className="size-3.5" />
            {t("auth.signInGetCredits")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    // The wrapper stays wider than the composer on purpose (it is the hit area
    // for the floating stage); PromptComposer centres itself inside it, so the
    // input lines up with the message column. Safe-area padding keeps the box
    // clear of a phone's home indicator.
    <div className="relative z-10 px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] pt-1 sm:px-5">
      <PromptComposer
        prompts={[]}
        placeholder={t("chat.placeholder")}
        models={modelOptions}
        modelId={selectedModelId}
        onModelChange={handleModelChange}
        attachments={pending.map((attachment) => ({
          id: attachment.id,
          name: attachment.name,
          kind: attachment.kind,
        }))}
        attachPending={busyFiles}
        onAttach={(files) => void handleFiles(files)}
        onRemoveAttachment={(id) => void removeAttachment(id)}
        value={text}
        onChange={setText}
        slashCommands={slashCommands}
        streaming={!!streaming}
        onStop={stop}
        stopLabel={t("chat.stop")}
        focusSignal={focusSignal}
        hintText={t("chat.placeholderHint")}
        trailingActions={trailingActions}
        modelLeading={modelLeading}
        labels={{
          form: t("chat.composerLabel"),
          input: t("chat.composerLabel"),
          attach: t("chat.attach"),
          model: t("chat.modelLabel"),
          remove: t("common.remove"),
          send: t("chat.send"),
          files: t("chat.attachedFiles"),
        }}
        onSubmit={(submission) => void handleSubmit(submission)}
      />
    </div>
  );
}
