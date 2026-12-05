// chat feature: MessageItem; change its UI/flow here and keep related state/API calls in sync.
import "@/styles/jetbrains-mono.css";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  AlertTriangle,
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  CornerDownRight,
  Copy,
  FileText,
  Pencil,
  Play,
  RefreshCw,
  Route,
  Lightbulb,
  SquarePen,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { OpenHarnexModelIcon } from "@/components/Logo";
import { ProviderIcon } from "@/components/ProviderIcon";
import { MenuFrame } from "@/components/ui/menu-frame";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useJellyStretch } from "@/lib/useJellyStretch";
import { ArtifactCard } from "@/features/chat/ArtifactCard";
import { Markdown } from "@/features/chat/Markdown";
import { SkillIcon } from "@/features/chat/SkillPicker";
import { branchInfo } from "@/lib/branching";
import {
  deriveFallbackFollowUpSuggestions,
  extractFollowUpSuggestions,
} from "@/lib/followUpSuggestions";
import { getStatusPhase, resolveLiveStatus, stripStatusTags } from "@/lib/liveStatus";
import { resolveStatusMode } from "@/lib/statusManager";
import { MessageStatusSlot } from "./StreamStatus";
import { splitChatAndArtifact, looksLikeWebProject } from "@/lib/codefiles";
import { isTechnicalErrorMessage, localizeError } from "@/lib/errors";
import { replyIsCutOff } from "@/lib/cutOff";
import { errorHint } from "@/lib/http";
import { copyToClipboard } from "@/lib/export";
import { providerDisplayName } from "@/lib/bundled";
import { useT } from "@/lib/i18n";
import { containsPersianOrArabic, ensurePersianFont } from "@/lib/loadPersianFont";
import { estimateTokens, formatCost, formatCreditsDisplay, formatRelativeTime } from "@/lib/tokens";
import { cn } from "@/lib/utils";
import { useChatsStore, type StreamingState } from "@/stores/chats";
import { useUiStore } from "@/stores/ui";
import { useAllModels, useAllProviders } from "@/stores/catalog";
import {
  isAdminPublicRouter,
  isRouterSelectionId,
  parseRouterSelectionId,
  useRoutersStore,
} from "@/stores/routers";
import { useSettingsStore } from "@/stores/settings";
import type { Attachment, Message } from "@/lib/types";
import { useObjectUrl } from "@/components/ModelIdentity";

function IconButton({
  label,
  onClick,
  children,
  danger,
  active,
  disabled,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  danger?: boolean;
  active?: "up" | "down";
  disabled?: boolean;
}) {
  const jellyRef = useJellyStretch<HTMLButtonElement>(undefined, {
    bounce: 0.65,
    dragReachX: 14,
    dragReachY: 10,
  });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          ref={jellyRef}
          type="button"
          onClick={onClick}
          disabled={disabled}
          aria-label={label}
          aria-pressed={active ? true : undefined}
          className={cn(
            "inline-flex size-7 items-center justify-center rounded-[8px] text-[var(--faint)] transition-colors hover:bg-[var(--surface-2)] hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ring)] disabled:opacity-40",
            danger && "hover:bg-[var(--destructive-soft)] hover:text-[var(--destructive)]",
            active === "up" && "bg-[var(--success-soft)] text-[var(--success)] hover:bg-[var(--success-soft)] hover:text-[var(--success)]",
            active === "down" && "bg-[var(--destructive-soft)] text-[var(--destructive)] hover:bg-[var(--destructive-soft)] hover:text-[var(--destructive)]",
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function AttachmentStrip({ attachments }: { attachments: Attachment[] }) {
  if (attachments.length === 0) return null;
  return (
    <div className="mb-2 flex flex-wrap gap-2">
      {attachments.map((attachment) => (
        <AttachmentTile key={attachment.id} attachment={attachment} />
      ))}
    </div>
  );
}

function AttachmentTile({ attachment }: { attachment: Attachment }) {
  const thumb = useObjectUrl(attachment.blob);
  const frame = attachment.frames?.[0];
  if (attachment.kind === "image") {
    return (
      <img
        src={thumb}
        alt={attachment.name}
        className="size-20 rounded-[10px] border border-[var(--border)] object-cover"
      />
    );
  }
  if (attachment.kind === "video") {
    return (
      <span className="relative flex size-20 items-center justify-center overflow-hidden rounded-[10px] border border-[var(--border)] bg-black/40">
        {frame ? <img src={frame} alt={attachment.name} className="size-full object-cover opacity-85" /> : null}
        <span className="absolute inset-0 grid place-items-center bg-black/25">
          <Clapperboard className="size-4 text-white" />
        </span>
      </span>
    );
  }
  return (
    <span className="flex max-w-[220px] items-center gap-2 rounded-[9px] border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-[11.5px] text-[var(--foreground-soft)]">
      <FileText className="size-3.5 shrink-0 text-[var(--muted-foreground)]" />
      <span className="truncate">{attachment.name}</span>
    </span>
  );
}

function BranchNav({ message, compact }: { message: Message; compact?: boolean }) {
  const t = useT();
  const messages = useChatsStore((s) => s.messages);
  const switchBranch = useChatsStore((s) => s.switchBranch);
  const info = branchInfo(messages, message);
  if (info.total < 2) return null;
  return (
    <span className={cn("inline-flex items-center gap-0.5 text-[11px] text-[var(--faint)]", compact && "opacity-100")}>
      <button
        type="button"
        aria-label={t("chat.prevBranch")}
        onClick={() => switchBranch(message.id, -1)}
        className="grid size-6 place-items-center rounded-[6px] transition-colors hover:bg-[var(--surface-2)] hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ring)]"
      >
          <ChevronLeft className="size-3.5" />
      </button>
      <span className="min-w-[26px] text-center font-mono tabular-nums">
        {info.index + 1}/{info.total}
      </span>
      <button
        type="button"
        aria-label={t("chat.nextBranch")}
        onClick={() => switchBranch(message.id, 1)}
        className="grid size-6 place-items-center rounded-[6px] transition-colors hover:bg-[var(--surface-2)] hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ring)]"
      >
          <ChevronRight className="size-3.5" />
      </button>
    </span>
  );
}

const FEEDBACK_KEY = "openharnex.msg.feedback";

function readFeedback(messageId: string): "up" | "down" | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(FEEDBACK_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, "up" | "down">;
    return map[messageId] ?? null;
  } catch {
    return null;
  }
}

function writeFeedback(messageId: string, value: "up" | "down" | null): void {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(FEEDBACK_KEY);
    const map: Record<string, "up" | "down"> = raw ? (JSON.parse(raw) as Record<string, "up" | "down">) : {};
    if (value) map[messageId] = value;
    else delete map[messageId];
    window.localStorage.setItem(FEEDBACK_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota / privacy-mode errors.
  }
}

interface MessageItemProps {
  message: Message;
  streaming: StreamingState | null;
  isLast: boolean;
}

export function MessageItem({ message, streaming, isLast }: MessageItemProps) {
  const t = useT();
  const lang = useSettingsStore((s) => s.settings.lang);
  const showReasoning = useSettingsStore((s) => s.settings.showReasoning);
  const providers = useAllProviders();
  const models = useAllModels();
  const publicRouters = useRoutersStore((s) => s.publicRouters);
  const localRouters = useRoutersStore((s) => s.localRouters);
  const attachments = useChatsStore((s) => s.attachments);
  const chatPreviewEnabled = useChatsStore(
    (s) => s.chats.find((c) => c.id === message.chatId)?.previewEnabled === true,
  );
  const regenerate = useChatsStore((s) => s.regenerate);
  const send = useChatsStore((s) => s.send);
  const continueMessage = useChatsStore((s) => s.continueMessage);
  const deleteMessage = useChatsStore((s) => s.deleteMessage);
  const editAndResend = useChatsStore((s) => s.editAndResend);
  const isStreaming = streaming?.messageId === message.id;
  const [copied, setCopied] = React.useState(false);
  const [feedback, setFeedback] = React.useState<"up" | "down" | null>(() => readFeedback(message.id));
  const [editing, setEditing] = React.useState(false);
  const [editText, setEditText] = React.useState(message.content);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [reasoningOpen, setReasoningOpen] = React.useState(false);
  const reduceMotion = useReducedMotion();

  React.useEffect(() => {
    setFeedback(readFeedback(message.id));
  }, [message.id]);

  React.useEffect(() => {
    if (containsPersianOrArabic(message.content) || containsPersianOrArabic(message.reasoning)) {
      ensurePersianFont();
    }
  }, [message.content, message.reasoning]);

  const toggleFeedback = (kind: "up" | "down") => {
    const next = feedback === kind ? null : kind;
    setFeedback(next);
    writeFeedback(message.id, next);
  };

  const routerId =
    message.modelId && isRouterSelectionId(message.modelId)
      ? parseRouterSelectionId(message.modelId)
      : null;
  const matchedPublicRouter = routerId
    ? publicRouters.find((r) => r.id === routerId)
    : undefined;
  const matchedLocalRouter = routerId
    ? localRouters.find((r) => r.id === routerId)
    : undefined;
  const isAdminNativeRouterMsg =
    Boolean(matchedPublicRouter && isAdminPublicRouter(matchedPublicRouter)) ||
    (message.providerId === "router" && Boolean(routerId) && !matchedLocalRouter && !matchedPublicRouter);
  const isUserRouterMsg =
    Boolean(matchedLocalRouter) ||
    Boolean(matchedPublicRouter && !isAdminPublicRouter(matchedPublicRouter));

  const provider = isAdminNativeRouterMsg || isUserRouterMsg
    ? undefined
    : providers.find((p) => p.id === message.providerId);
  // Messages store the provider-side model id, but older/imported rows may hold
  // the local row id, so accept either before falling back to the raw value.
  const model = isAdminNativeRouterMsg || isUserRouterMsg
    ? undefined
    : (models.find((m) => m.id === message.modelId && (!message.providerId || m.providerId === message.providerId)) ??
      models.find((m) => m.modelId === message.modelId && (!message.providerId || m.providerId === message.providerId)) ??
      models.find((m) => m.id === message.modelId) ??
      models.find((m) => m.modelId === message.modelId));
  const providerName = isAdminNativeRouterMsg
    ? "OpenHarnex"
    : provider
      ? providerDisplayName(provider)
      : t("chat.assistant");
  const modelName = isAdminNativeRouterMsg
    ? (matchedPublicRouter?.name ?? message.modelDisplayName ?? "OpenHarnex")
    : isUserRouterMsg
      ? (matchedLocalRouter?.name ?? matchedPublicRouter?.name ?? message.modelDisplayName ?? t("router.badge"))
      : (model?.displayName ?? message.modelDisplayName ?? message.modelId ?? "");

  // `<status>` live-status tags are hidden from every human-facing surface
  // (the sanitizer already strips them; this also covers older/partial rows).
  const rawContent = isStreaming ? streaming?.content ?? "" : message.content;
  const content = React.useMemo(() => stripStatusTags(rawContent, { streaming: isStreaming }), [rawContent, isStreaming]);
  const messagesForStatus = useChatsStore((s) => s.messages);
  const userPrompt = React.useMemo(() => {
    // Walk parentId links (NEVER raw array indices, since IndexedDB arrays can be sorted by id!)
    const byId = new Map(messagesForStatus.map((m) => [m.id, m]));
    let cursor = message.parentId ? byId.get(message.parentId) : undefined;
    let hops = 0;
    while (cursor && hops < 32) {
      if (cursor.role === "user") return cursor.content;
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
      hops += 1;
    }
    // Chronological fallback when parentId is null
    const earlier = messagesForStatus
      .filter((m) => m.role === "user" && m.createdAt <= message.createdAt)
      .sort((a, b) => b.createdAt - a.createdAt);
    return earlier[0]?.content ?? "";
  }, [messagesForStatus, message.parentId, message.createdAt]);
  const skillMode = useUiStore((s) => s.skillMode);
  // Status vocabulary follows the skill the backend actually classified for
  // this reply (then a local prompt guess), not a manually pinned mode.
  const liveSkillId = isStreaming ? streaming?.skillId ?? message.skillId : message.skillId;
  const statusMode = resolveStatusMode({
    skillId: liveSkillId,
    skillMode,
    prompt: userPrompt,
    previewEnabled: chatPreviewEnabled,
  });
  // Two-stage live status: "Thinking…" until the first stream chunk, then the
  // concrete action (model <status> tag → stream signals → prompt verb/object).
  const liveStatusTag = isStreaming ? streaming?.liveStatus ?? null : null;
  const statusPhase = getStatusPhase({
    isStreaming,
    content,
    reasoning: isStreaming ? streaming?.reasoning : undefined,
    liveStatus: liveStatusTag,
  });
  const actionStatus = React.useMemo(
    () =>
      statusPhase === "idle"
        ? ""
        : resolveLiveStatus({
            phase: statusPhase,
            userPrompt,
            lang: lang === "fa" ? "fa" : "en",
            mode: statusMode,
            liveStatus: liveStatusTag,
            reasoning: streaming?.reasoning || undefined,
            streamText: content || undefined,
          }),
    [statusPhase, userPrompt, lang, statusMode, liveStatusTag, streaming?.reasoning, content],
  );
  // BYOK transparency chip (spec 8.3): tokens in/out + estimated $ cost.
  const costChip = React.useMemo(() => {
    if (isStreaming) return null;
    const pricing = model?.pricing;
    if (!pricing) return null;
    const tokensOut = message.stats?.tokensOut;
    if (typeof tokensOut !== "number") return null;
    const tokensIn = message.stats?.tokensIn ?? estimateTokens(userPrompt);
    const cost =
      (tokensIn / 1_000_000) * pricing.prompt +
      (tokensOut / 1_000_000) * pricing.completion;
    return { tokensOut, cost };
  }, [isStreaming, model?.pricing, message.stats?.tokensOut, message.stats?.tokensIn, userPrompt]);
  // Hide the machine-readable suggestions footer (complete or in-flight) from
  // every human-facing surface: markdown, artifact splitter, clipboard, editor.
  const { text: displayText, suggestions: followUpSuggestions } = React.useMemo(() => {
    const extracted = extractFollowUpSuggestions(content);
    if (extracted.suggestions.length > 0 || isStreaming || !extracted.text.trim()) {
      return extracted;
    }
    return {
      text: extracted.text,
      suggestions: deriveFallbackFollowUpSuggestions(
        extracted.text,
        userPrompt,
        lang === "fa" ? "fa" : "en",
      ),
    };
  }, [content, isStreaming, userPrompt, lang]);
  const reasoning = isStreaming ? streaming?.reasoning ?? "" : message.reasoning ?? "";
  const activeSkillId = isStreaming ? streaming?.skillId ?? message.skillId : message.skillId;
  const activeSkillSources = isStreaming
    ? streaming?.skillSourcesCount ?? message.skillSourcesCount ?? 0
    : message.skillSourcesCount ?? 0;
  const messageAttachments = attachments.filter((a) => message.attachments.includes(a.id));

  // In preview-enabled project chats (website/game/app builds), keep raw code
  // out of the chat bubble — render clean prose + the live ArtifactCard instead.
  // Keep build card labels & derived steps in English regardless of UI locale.
  // Project code NEVER lands in the bubble: besides preview-enabled chats, any
  // reply that is plainly building a web project (HTML document, named entry
  // file, <plan>) is routed to the card + preview panel, even when the backend
  // intent check was unavailable. Ordinary snippets stay normal code blocks.
  const artifact = React.useMemo(() => {
    if (message.role !== "assistant" || !displayText) return null;
    if (!chatPreviewEnabled && !looksLikeWebProject(displayText)) return null;
    return splitChatAndArtifact(displayText, isStreaming, "en");
  }, [message.role, chatPreviewEnabled, displayText, isStreaming]);

  React.useEffect(() => {
    if (isStreaming && reasoning && showReasoning) setReasoningOpen(true);
  }, [isStreaming, reasoning, showReasoning]);

  const copy = async () => {
    if (await copyToClipboard(displayText)) {
      setCopied(true);
      toast.success(t("toast.copied"));
      window.setTimeout(() => setCopied(false), 1500);
    } else {
      toast.error(t("common.clipboardDenied"));
    }
  };

  const startEdit = () => {
    setEditText(displayText);
    setEditing(true);
  };

  const submitEdit = async () => {
    if (!editText.trim()) return;
    setEditing(false);
    await editAndResend(message.id, editText);
  };

  if (message.role === "user") {
    return (
      <motion.article
        initial={reduceMotion ? false : { opacity: 0, y: 16, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
        className="group/msg flex flex-col items-end gap-1.5 py-2.5"
      >
        <div className="flex max-w-[min(86%,46rem)] flex-col items-end gap-2">
          {messageAttachments.length > 0 && (
            <div className="flex flex-wrap justify-end gap-2">
              <AttachmentStrip attachments={messageAttachments} />
            </div>
          )}
          {editing ? (
            <MenuFrame
              className="w-[min(86vw,640px)] p-2"
              style={{ "--hl": 1 } as React.CSSProperties}
            >
              <textarea
                autoFocus
                value={editText}
                onChange={(event) => setEditText(event.target.value)}
                rows={Math.min(10, Math.max(2, editText.split("\n").length + 1))}
                className="w-full resize-none bg-transparent px-2 py-1.5 text-[13.5px] leading-relaxed text-foreground outline-none"
                aria-label={t("chat.edit")}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void submitEdit();
                  }
                  if (event.key === "Escape") setEditing(false);
                }}
              />
              <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] px-1 pt-2">
                <span className="text-[10.5px] text-[var(--faint)]">{t("chat.editHint")}</span>
                <span className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    className="inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-[11.5px] text-[var(--muted-foreground)] hover:bg-[var(--surface-2)] hover:text-foreground"
                  >
                    <X className="size-3" /> {t("common.cancel")}
                  </button>
                  <button
                    type="button"
                    onClick={submitEdit}
                    disabled={!editText.trim()}
                    className="inline-flex h-7 items-center gap-1 rounded-[7px] bg-[var(--primary)] px-2.5 text-[11.5px] font-medium text-[var(--primary-foreground)] disabled:opacity-40"
                  >
                    <Check className="size-3" /> {t("chat.send")}
                  </button>
                </span>
              </div>
            </MenuFrame>
          ) : (
            <MenuFrame
              className="px-4 py-2.5"
              style={{ "--hl": 1 } as React.CSSProperties}
            >
              {message.editContext ? (
                <div className="mb-1.5 flex items-center">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        dir="ltr"
                        className="inline-flex max-w-[260px] items-center gap-1.5 rounded-full border border-[color-mix(in_oklab,var(--accent)_35%,var(--border))] bg-[color-mix(in_oklab,var(--accent)_12%,var(--surface-2))] px-2 py-0.5 font-mono text-[10.5px] font-medium text-foreground/90"
                      >
                        <SquarePen className="size-2.5 shrink-0 text-[var(--accent)]" />
                        <span className="truncate">{message.editContext.label}</span>
                        {message.editContext.text ? (
                          <span className="truncate text-[var(--muted-foreground)]">
                            · {message.editContext.text.slice(0, 28)}
                          </span>
                        ) : null}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-[320px] break-all font-mono text-[10.5px]">
                      {message.editContext.selector}
                    </TooltipContent>
                  </Tooltip>
                </div>
              ) : null}
              <Markdown content={message.content} className="prose-chat [&_p]:my-0.5" />
            </MenuFrame>
          )}
        </div>
        <div className="flex items-center gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover/msg:opacity-100 sm:group-focus-within/msg:opacity-100">
          <BranchNav message={message} />
          <span className="text-[10.5px] text-[var(--faint)]">{formatRelativeTime(message.createdAt, lang)}</span>
          <IconButton label={t("common.copy")} onClick={copy}>
            {copied ? <Check className="size-3.5 text-[var(--success)]" /> : <Copy className="size-3.5" />}
          </IconButton>
          <IconButton label={t("chat.edit")} onClick={startEdit}>
            <Pencil className="size-3.5" />
          </IconButton>
          <IconButton label={t("chat.deleteMessage")} onClick={() => setConfirmOpen(true)} danger>
            <Trash2 className="size-3.5" />
          </IconButton>
        </div>
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title={t("chat.deleteMessage")}
          description={t("chat.editHint")}
          confirmLabel={t("common.delete")}
          cancelLabel={t("common.cancel")}
          destructive
          onConfirm={() => deleteMessage(message.id)}
        />
      </motion.article>
    );
  }

  const errorMessage = message.error ? localizeError(message.error.message, t, message.error.kind) : null;
  const isTechnicalError = message.error
    ? isTechnicalErrorMessage(message.error.kind, message.error.message)
    : false;
  const hint =
    message.error && message.error.message !== "error.noKey" && message.error.message !== "error.vaultLocked"
      ? errorHint(message.error.kind, lang)
      : null;

  return (
    <motion.article
      initial={reduceMotion ? false : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
      className="group/msg flex gap-3 py-2.5"
      aria-busy={isStreaming}
    >
      <div className="pt-0.5">
        {isAdminNativeRouterMsg ? (
          <OpenHarnexModelIcon size={30} variant="tile" />
        ) : isUserRouterMsg ? (
          <span
            aria-hidden="true"
            className="grid size-[30px] shrink-0 place-items-center rounded-[9px] border border-[var(--border)] bg-[var(--primary)]/10 text-[var(--primary)]"
          >
            <Route className="size-4" />
          </span>
        ) : (
          <ProviderIcon
            icon={provider?.icon ?? model?.icon}
            name={providerName}
            color={provider?.color}
            baseUrl={provider?.baseUrl}
            modelName={modelName}
            modelId={model?.modelId ?? message.modelId}
            size={30}
          />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex min-h-6 flex-wrap items-center gap-1.5">
          <span className="truncate text-[12.5px] font-semibold text-foreground">{modelName || providerName}</span>
          {isUserRouterMsg ? (
            <span className="inline-flex shrink-0 items-center rounded-full border border-[color-mix(in_oklab,var(--primary)_40%,transparent)] bg-[var(--primary-soft)] px-1.5 py-[1px] text-[9.5px] font-semibold leading-tight text-[var(--primary)]">
              {t("router.badge")}
            </span>
          ) : !isAdminNativeRouterMsg && model ? (
            <span className="hidden rounded-[5px] border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--faint)] sm:inline">
              {model.modelId}
            </span>
          ) : null}
          {activeSkillId && activeSkillId !== "chat" ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-2)]/80 px-2 py-0.5 text-[10px] font-medium text-[var(--muted-foreground)]">
              <SkillIcon mode={activeSkillId} size={11} />
              <span>{t(`skill.${activeSkillId}`)}</span>
              {activeSkillSources > 0 ? (
                <span className="text-[var(--faint)]">
                  · {t("skill.sourcesBadge", { n: activeSkillSources })}
                </span>
              ) : null}
            </span>
          ) : null}
          <span className="text-[10.5px] text-[var(--faint)]">{formatRelativeTime(message.createdAt, lang)}</span>
        </div>
        <MessageStatusSlot phase={statusPhase} status={actionStatus} />

        {showReasoning && reasoning ? (
          <div className="mb-2">
            <button
              type="button"
              onClick={() => setReasoningOpen((value) => !value)}
              aria-expanded={reasoningOpen}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--muted-foreground)] transition-colors hover:text-foreground"
            >
              <Brain className="size-3" />
              {isStreaming ? t("chat.thinking") : t("chat.reasoning")}
              <ChevronRight className={cn("size-3 transition-transform", reasoningOpen && "rotate-90")} />
            </button>
            <AnimatePresence initial={false}>
              {reasoningOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.18 }}
                  className="overflow-hidden"
                >
                  <div className="mt-1.5 max-h-[280px] overflow-y-auto whitespace-pre-wrap rounded-[10px] border border-[var(--border)] bg-[var(--surface-2)]/50 px-3 py-2 text-[12px] leading-relaxed text-[var(--muted-foreground)]">
                    {reasoning}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        ) : null}

        {messageAttachments.length > 0 && <AttachmentStrip attachments={messageAttachments} />}

        {artifact && (artifact.hasCode || (isStreaming && artifact.beforeText)) ? (
          <>
            {artifact.beforeText ? (
              <Markdown content={artifact.beforeText} streaming={isStreaming && !artifact.hasCode} />
            ) : null}
            {artifact.hasCode ? (
              <ArtifactCard
                messageId={message.id}
                artifact={artifact}
                skillMode={activeSkillId}
                unfinished={!isStreaming && replyIsCutOff(message)}
              />
            ) : null}
            {artifact.afterText ? (
              <Markdown content={artifact.afterText} streaming={isStreaming} />
            ) : null}
          </>
        ) : displayText ? (
          <Markdown content={displayText} streaming={isStreaming} />
        ) : null}

        {errorMessage ? (
          <div
            role="alert"
            className="mt-2 rounded-[12px] border border-[color-mix(in_oklab,var(--warning)_35%,transparent)] bg-[color-mix(in_oklab,var(--warning)_12%,transparent)] px-3 py-2.5"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-[var(--warning)]" />
              <div className="min-w-0 flex-1">
                <p className="text-[12.5px] font-medium text-[var(--warning)]">{isTechnicalError ? t("chat.serverBusyTitle") : t("chat.error")}</p>
                <p className="mt-0.5 break-words text-[12px] leading-relaxed text-[var(--foreground-soft)]">{errorMessage}</p>
                {hint ? <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--muted-foreground)]">{hint}</p> : null}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => regenerate(message.id)}
                    className="inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-[var(--border-strong)] px-2.5 text-[11.5px] font-medium text-foreground hover:bg-[var(--surface-2)]"
                  >
                    <RefreshCw className="size-3" /> {t("chat.retry")}
                  </button>
                  {message.status === "interrupted" ||
                  message.error?.message === "error.interrupted" ||
                  message.content.trim() ? (
                    <button
                      type="button"
                      onClick={() => void continueMessage(message.id)}
                      className="inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-[color-mix(in_oklab,var(--primary)_45%,var(--border-strong))] bg-[var(--primary-soft)] px-2.5 text-[11.5px] font-medium text-[var(--primary)] hover:bg-[var(--primary-soft)] hover:brightness-110"
                    >
                      <Play className="size-3" /> {t("chat.continueReply")}
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {!isStreaming && !message.error && replyIsCutOff(message) ? (
          // The model stopped at its length limit, or the connection ended inside the answer. The app already tried
          // to finish it by itself; if the reply is still unfinished, this is the way to carry it on.
          <div
            role="status"
            data-slot="reply-cut-off"
            className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[12px] border border-[color-mix(in_oklab,var(--warning)_35%,transparent)] bg-[color-mix(in_oklab,var(--warning)_10%,transparent)] px-3 py-2.5"
          >
            <AlertTriangle className="size-3.5 shrink-0 text-[var(--warning)]" />
            <span className="min-w-0 flex-1 text-[12.5px] leading-relaxed text-[var(--foreground-soft)]">{t("chat.cutOff")}</span>
            <button
              type="button"
              onClick={() => void continueMessage(message.id)}
              className="inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-[color-mix(in_oklab,var(--primary)_45%,var(--border-strong))] bg-[var(--primary-soft)] px-2.5 text-[11.5px] font-medium text-[var(--primary)] hover:brightness-110"
            >
              <Play className="size-3" /> {t("chat.continueReply")}
            </button>
          </div>
        ) : null}

        {!isStreaming && !message.error && followUpSuggestions.length > 0 ? (
          <div
            className="mt-2 flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label={t("chat.followUpSuggestionsAria")}
          >
            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[var(--faint)]">
              <Lightbulb className="size-3" aria-hidden="true" />
              {t("chat.followUpSuggestions")}
            </span>
            {followUpSuggestions.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                dir="auto"
                onClick={() => void send(suggestion)}
                className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-2)]/70 px-2.5 text-[11px] text-foreground/85 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)] hover:text-foreground"
              >
                <CornerDownRight className="size-3 shrink-0 opacity-60" aria-hidden="true" />
                <span className="truncate">{suggestion}</span>
              </button>
            ))}
          </div>
        ) : null}

        {!isStreaming ? (
          <div className="mt-2 flex flex-wrap items-center gap-1">
            <IconButton label={t("common.copy")} onClick={copy}>
              {copied ? <Check className="size-3.5 text-[var(--success)]" /> : <Copy className="size-3.5" />}
            </IconButton>
            <IconButton label={t("chat.regenerate")} onClick={() => regenerate(message.id)} disabled={isStreaming}>
              <RefreshCw className="size-3.5" />
            </IconButton>
            <IconButton
              label={t("chat.like")}
              onClick={() => toggleFeedback("up")}
              active={feedback === "up" ? "up" : undefined}
            >
              <ThumbsUp className="size-3.5" />
            </IconButton>
            <IconButton
              label={t("chat.dislike")}
              onClick={() => toggleFeedback("down")}
              active={feedback === "down" ? "down" : undefined}
            >
              <ThumbsDown className="size-3.5" />
            </IconButton>
            <BranchNav message={message} />
            {message.stats ? (
              <span className="ml-auto flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-[var(--faint)]">
                {typeof message.stats.latencyMs === "number" && <span>{(message.stats.latencyMs / 1000).toFixed(1)}s</span>}
                {typeof message.stats.tokensOut === "number" && <span>{message.stats.tokensOut} tok</span>}
                {costChip && <span title={t("chat.costEstimateHint")}>{formatCost(costChip.cost)}</span>}
                {typeof message.stats.creditsCharged === "number" && message.stats.creditsCharged > 0 && (
                  <span
                    className="tabular-nums"
                    title={t("chat.creditsChargedHint")}
                    data-testid="message-credits-charged"
                  >
                    −{formatCreditsDisplay(message.stats.creditsCharged)}
                  </span>
                )}
                {message.stats.finishReason === "aborted" && <span className="text-[var(--warning)]">{t("chat.stopped")}</span>}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </motion.article>
  );
}

export function useLocalizedTime(timestamp: number): string {
  const lang = useSettingsStore((s) => s.settings.lang);
  return formatRelativeTime(timestamp, lang);
}
