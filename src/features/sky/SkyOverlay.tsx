// SkyHarness floating overlay bar. Rendered in its own frameless,
// always-on-top Electron window (hash route `#sky-overlay`) so it never
// steals focus from the target app and can be excluded from captures.
// The same component also powers the in-app launcher when needed.
import * as React from "react";
import { ChevronDown, ChevronUp, Mic, MicOff, OctagonX, Send, Settings2 } from "lucide-react";
import { describeAction, type SkyAction } from "./types";
import { useSkyStore } from "./store";
import { SttError, startWebStt, sttDestination } from "./stt";
import { skyDesktop } from "./desktopBridge";
import { useProvidersStore } from "@/stores/providers";
import { useSettingsStore } from "@/stores/settings";
import { useUiStore } from "@/stores/ui";
import { useT } from "@/lib/i18n";

/** Map an agent error code to a translated, user-facing message. */
function useErrorText(code: string): string {
  const t = useT();
  switch (code) {
    case "noVisionModel":
      return t("sky.noVisionModel");
    case "desktopOnly":
      return t("sky.desktopOnlyError");
    case "tokenBudget":
      return t("sky.tokenBudgetError");
    default:
      return code ? `${t("sky.taskFailed")} ${code}` : "";
  }
}

interface PendingConfirm {
  action: SkyAction;
  reason: string;
  resolve: (approved: boolean) => void;
}

export function SkyOverlay({ standalone = true }: { standalone?: boolean }) {
  const t = useT();
  const settings = useSkyStore((s) => s.settings);
  const status = useSkyStore((s) => s.status);
  const statusDetail = useSkyStore((s) => s.statusDetail);
  const lastSay = useSkyStore((s) => s.lastSay);
  const agent = useSkyStore((s) => s.agent);
  const setStatus = useSkyStore((s) => s.setStatus);
  const setSay = useSkyStore((s) => s.setSay);
  const loadSky = useSkyStore((s) => s.load);
  const providers = useProvidersStore((s) => s.providers);
  const models = useProvidersStore((s) => s.models);
  const getKey = useProvidersStore((s) => s.getKey);
  const proxyUrl = useSettingsStore((s) => s.settings.proxyUrl);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const setView = useUiStore((s) => s.setView);

  const [text, setText] = React.useState("");
  const [collapsed, setCollapsed] = React.useState(false);
  const [listening, setListening] = React.useState(false);
  const [interim, setInterim] = React.useState("");
  const [errorText, setErrorText] = React.useState("");
  const [steps, setSteps] = React.useState(0);
  const [tokens, setTokens] = React.useState({ tin: 0, tout: 0 });
  const [pending, setPending] = React.useState<PendingConfirm | null>(null);
  const stopRef = React.useRef<(() => void) | null>(null);
  const translatedError = useErrorText(errorText);

  React.useEffect(() => {
    void loadSky();
  }, [loadSky]);

  // Global Esc×2 kill switch (in-window) + native helper subscription.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && agent?.onEscape()) {
        setStatus("stopped");
      }
    };
    window.addEventListener("keydown", onKey);
    const unsubscribe = skyDesktop()?.onKillSwitch(() => {
      agent?.stop("Esc pressed twice (system)");
      setStatus("stopped");
    });
    return () => {
      window.removeEventListener("keydown", onKey);
      unsubscribe?.();
    };
  }, [agent, setStatus]);

  const modelLabel = React.useMemo(() => {
    const m = models.find((x) => x.providerId === settings.providerId && x.modelId === settings.modelId);
    if (m) return m.displayName || m.modelId;
    const vision = models.find((x) => x.enabled && x.capabilities.includes("vision"));
    if (vision) {
      const p = providers.find((x) => x.id === vision.providerId);
      return `${p?.name ?? ""} · ${vision.displayName || vision.modelId}`;
    }
    return settings.modelId || "—";
  }, [models, providers, settings.providerId, settings.modelId]);

  const stopAll = React.useCallback(() => {
    agent?.stop("stopped by user");
    stopRef.current?.();
    stopRef.current = null;
    setListening(false);
    setStatus("stopped");
    pending?.resolve(false);
    setPending(null);
  }, [agent, pending, setStatus]);

  const runTask = React.useCallback(
    async (instruction: string) => {
      if (!agent || !instruction.trim()) return;
      setErrorText("");
      setSteps(0);
      setTokens({ tin: 0, tout: 0 });
      setSay("");
      const s = useSkyStore.getState().settings;
      const result = await agent.run({
        instruction,
        settings: s,
        providers: useProvidersStore.getState().providers,
        models: useProvidersStore.getState().models,
        getKey,
        proxyUrl: proxyUrl || undefined,
        events: {
          onStatus: (next, detail) => setStatus(next, detail),
          onSay: (sayText) => setSay(sayText),
          onStep: (desc) => {
            void desc;
            setSteps((n) => n + 1);
          },
          confirm: (action, reason) =>
            new Promise<boolean>((resolve) => {
              setPending({ action, reason, resolve });
            }),
        },
      });
      setTokens({ tin: result.tokensIn, tout: result.tokensOut });
      if (result.error) setErrorText(result.error);
    },
    [agent, getKey, proxyUrl, setSay, setStatus],
  );

  const toggleMic = React.useCallback(() => {
    if (listening) {
      stopRef.current?.();
      stopRef.current = null;
      setListening(false);
      if (status === "listening") setStatus("idle");
      return;
    }
    const s = useSkyStore.getState().settings;
    if (sttDestination(s) !== "browser-service") {
      // Local/cloud STT needs a recorded blob (MediaRecorder); the overlay's
      // quick path uses Web Speech. Fog-of-war: tell the user, never fake it.
      setErrorText("sttFailed");
      setSay(t("sky.sttFailed"));
      return;
    }
    const { session, done } = startWebStt(s, (txt) => {
      setInterim(txt);
      setText(txt);
    });
    stopRef.current = session.stop;
    setListening(true);
    setStatus("listening");
    void done
      .then((transcript) => {
        setListening(false);
        setInterim("");
        if (transcript.trim()) void runTask(transcript.trim());
      })
      .catch((err: unknown) => {
        setListening(false);
        setInterim("");
        setSay(err instanceof SttError ? err.message : t("sky.sttFailed"));
        setStatus("error");
      });
  }, [listening, runTask, setSay, setStatus, status, t]);

  const statusLabel =
    status === "listening"
      ? t("sky.listening")
      : status === "thinking"
        ? t("sky.thinking")
        : status === "acting"
          ? t("sky.acting")
          : status === "confirming"
            ? t("sky.confirming")
            : status === "paused"
              ? t("sky.paused")
              : status === "stopped"
                ? t("sky.stopped")
                : status === "done"
                  ? t("sky.done")
                  : status === "error"
                    ? t("sky.error")
                    : t("sky.idle");

  const busy = status === "thinking" || status === "acting" || status === "confirming" || status === "listening";

  const bar = (
    <div className="sky-bar" data-sky-overlay role="toolbar" aria-label={t("sky.title")}>
      <span className="sky-bar-dot" data-status={status} aria-hidden="true" />
      <button
        type="button"
        className="sky-bar-btn"
        data-active={listening || undefined}
        onClick={toggleMic}
        aria-label={listening ? t("sky.micStop") : t("sky.micStart")}
        title={listening ? t("sky.micStop") : t("sky.micStart")}
      >
        {listening ? <MicOff size={16} /> : <Mic size={16} />}
      </button>
      {listening ? (
        <span className="sky-bar-wave" aria-hidden="true">
          <span /> <span /> <span /> <span /> <span />
        </span>
      ) : null}
      <input
        className="sky-bar-input"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void runTask(text);
          }
        }}
        placeholder={interim || t("sky.typeTask")}
        aria-label={t("sky.typeTask")}
      />
      <span className="sky-bar-status" title={statusDetail || lastSay}>
        <span>{statusLabel}</span>
        {steps > 0 ? <span className="sky-bar-meta">{t("sky.steps", { n: steps })}</span> : null}
      </span>
      <span className="sky-bar-meta" title={modelLabel}>
        {modelLabel} · {t("sky.tokens", { in: tokens.tin, out: tokens.tout })}
      </span>
      <button
        type="button"
        className="sky-bar-btn"
        onClick={() => void runTask(text)}
        disabled={!text.trim() || busy}
        aria-label={t("sky.send")}
        title={t("sky.send")}
      >
        <Send size={15} />
      </button>
      <button
        type="button"
        className="sky-bar-btn"
        data-danger="true"
        onClick={stopAll}
        aria-label={t("sky.stop")}
        title={`${t("sky.stop")} (Esc ×2)`}
      >
        <OctagonX size={16} />
      </button>
      <button
        type="button"
        className="sky-bar-btn"
        onClick={() => {
          if (!standalone) {
            setView("chat");
            setSettingsOpen(true);
          }
        }}
        aria-label={t("sky.openSettings")}
        title={t("sky.openSettings")}
      >
        <Settings2 size={15} />
      </button>
      <button
        type="button"
        className="sky-bar-btn"
        onClick={() => setCollapsed((v) => !v)}
        aria-label={collapsed ? t("sky.mode.guide") : t("sky.title")}
        title={t("sky.title")}
      >
        {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
      </button>
      {lastSay ? <span className="sky-say" title={lastSay}>{lastSay}</span> : null}
      {translatedError ? <span className="sky-say" role="alert">{translatedError}</span> : null}
    </div>
  );

  return (
    <>
      {standalone ? <div className="sky-overlay-shell">{collapsed ? null : bar}</div> : collapsed ? null : bar}
      {collapsed ? (
        <button type="button" className="sky-bar-btn" onClick={() => setCollapsed(false)} aria-label={t("sky.title")} title={t("sky.title")}>
          <Mic size={16} />
        </button>
      ) : null}
      {pending ? (
        <div className="sky-confirm-backdrop" role="alertdialog" aria-modal="true" aria-label={t("sky.confirmTitle")}>
          <div className="sky-confirm-card">
            <h3 className="text-[14px] font-semibold">{t("sky.confirmTitle")}</h3>
            <p className="text-[12.5px] leading-relaxed text-[var(--muted-foreground)]">
              {t("sky.confirmBody", { action: describeAction(pending.action), reason: pending.reason })}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="sky-bar-btn"
                style={{ width: "auto", padding: "0 16px", borderRadius: 999 }}
                onClick={() => {
                  pending.resolve(false);
                  setPending(null);
                }}
              >
                {t("sky.deny")}
              </button>
              <button
                type="button"
                className="sky-bar-btn"
                data-active="true"
                style={{ width: "auto", padding: "0 16px", borderRadius: 999 }}
                onClick={() => {
                  pending.resolve(true);
                  setPending(null);
                }}
              >
                {t("sky.allow")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
