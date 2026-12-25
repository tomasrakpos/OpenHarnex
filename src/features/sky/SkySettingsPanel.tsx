// SkyHarnex settings panel — additive tab inside the existing Settings
// dialog. Uses the existing base components/classes; new styles live in
// sky.css with the `sky-` prefix only.
import * as React from "react";
import { Eye, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import { useProvidersStore } from "@/stores/providers";
import { useSettingsStore } from "@/stores/settings";
import { isSkyDesktop, skyDesktop } from "./desktopBridge";
import type { SkyUpdateStatus } from "./desktopBridge";
import { clearSkyAudit, listSkyAudit } from "./db";
import { useSkyStore } from "./store";
import { sttDestination } from "./stt";
import type { SkyMode, SttBackend } from "./types";
import "./sky.css";
import type { SkyAuditEntry } from "./types";

const MODES: SkyMode[] = ["guide", "dry-run", "background", "drive"];

function linesToList(text: string): string[] {
  return text.split("\n").map((s) => s.trim()).filter(Boolean);
}

export function SkySettingsPanel() {
  const t = useT();
  const settings = useSkyStore((s) => s.settings);
  const update = useSkyStore((s) => s.update);
  const load = useSkyStore((s) => s.load);
  const proxyUrl = useSettingsStore((s) => s.settings.proxyUrl);
  const providers = useProvidersStore((s) => s.providers);
  const models = useProvidersStore((s) => s.models);
  const [audit, setAudit] = React.useState<SkyAuditEntry[]>([]);
  const [helperState, setHelperState] = React.useState<string>("");
  const [upd, setUpd] = React.useState<SkyUpdateStatus>({ state: "idle" });
  const [updBusy, setUpdBusy] = React.useState(false);
  void proxyUrl;

  React.useEffect(() => {
    void load();
    void listSkyAudit(50).then(setAudit).catch(() => setAudit([]));
    const bridge = skyDesktop();
    if (bridge) {
      void bridge.pingHelper().then((r) => {
        setHelperState(r.ok ? `helper v${r.version ?? "?"}` : `helper: ${r.detail ?? "unreachable"}`);
      }).catch(() => setHelperState("helper: unreachable"));
      void bridge.getUpdateStatus?.().then((s) => setUpd(s)).catch(() => undefined);
      return bridge.onUpdateStatus?.((s) => setUpd(s));
    }
    return undefined;
  }, [load]);

  const checkUpdates = React.useCallback(() => {
    const bridge = skyDesktop();
    if (!bridge?.checkUpdates) return;
    setUpdBusy(true);
    void bridge
      .checkUpdates()
      .then((s) => setUpd(s))
      .catch(() => setUpd({ state: "error" }))
      .finally(() => setUpdBusy(false));
  }, []);

  const installUpdate = React.useCallback(() => {
    const bridge = skyDesktop();
    if (!bridge?.installUpdate) return;
    setUpdBusy(true);
    void bridge
      .installUpdate()
      .then((ok) => {
        if (!ok) setUpdBusy(false);
      })
      .catch(() => setUpdBusy(false));
  }, []);

  // Classify common failure modes into one friendly line; the raw HTTP dump
  // lives in the collapsed "technical details" block instead of the message.
  const updFriendlyError = React.useMemo(() => {
    const d = `${upd.detail ?? ""} ${upd.technical ?? ""}`;
    if (/net:unreachable|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|getaddrinfo/i.test(d))
      return t("sky.updates.errorNet");
    if (/http:(401|403|404|429)|rate.?limit|abuse|forbidden|github/i.test(d))
      return t("sky.updates.errorGithub");
    return t("sky.updates.error");
  }, [upd.detail, upd.technical, t]);

  const updText =
    upd.state === "checking"
      ? t("sky.updates.checking")
      : upd.state === "downloading"
        ? `${t("sky.updates.downloading")}${typeof upd.percent === "number" ? ` ${upd.percent}%` : ""}`
        : upd.state === "ready"
          ? t("sky.updates.ready")
          : upd.state === "uptodate"
            ? t("sky.updates.uptodate")
            : upd.state === "error"
              ? updFriendlyError
              : upd.state === "unsupported"
                ? t("sky.updates.unsupported")
                : t("sky.updates.idle");

  const enabledProviders = providers.filter((p) => p.enabled);
  const modelOptions = models.filter((m) => m.enabled && enabledProviders.some((p) => p.id === m.providerId));

  const valueOf = (pid: string, mid: string) => (pid && mid ? `${pid}::${mid}` : "");
  const applyModel = (kind: "planner" | "grounding" | "decider", raw: string) => {
    const [pid, ...rest] = raw.split("::");
    const mid = rest.join("::");
    if (kind === "planner") void update({ providerId: pid ?? "", modelId: mid ?? "" });
    if (kind === "grounding") void update({ groundingProviderId: pid ?? "", groundingModelId: mid ?? "" });
    if (kind === "decider") void update({ deciderProviderId: pid ?? "", deciderModelId: mid ?? "" });
  };
  const modelSelect = (
    label: string,
    kind: "planner" | "grounding" | "decider",
    pid: string,
    mid: string,
    auto: boolean,
  ) => (
    <div className="sky-field">
      <Label className="text-[12px]">{label}</Label>
      <select
        className="sky-select"
        value={valueOf(pid, mid)}
        onChange={(e) => applyModel(kind, e.target.value)}
        aria-label={label}
      >
        {auto ? <option value="">{t("sky.autoVision")}</option> : null}
        {modelOptions.map((m) => {
          const p = enabledProviders.find((x) => x.id === m.providerId);
          return (
            <option key={`${m.providerId}::${m.modelId}`} value={`${m.providerId}::${m.modelId}`}>
              {p?.name ?? m.providerId} · {m.displayName || m.modelId}
              {m.capabilities.includes("vision") ? " 👁" : ""}
            </option>
          );
        })}
      </select>
    </div>
  );

  const dest = sttDestination(settings);
  const noticeKey =
    dest === "local-server"
      ? "sky.dataNoticeLocal"
      : dest === "cloud"
        ? "sky.dataNoticeCloud"
        : dest === "device"
          ? "sky.dataNoticeDevice"
          : "sky.dataNoticeWeb";
  // Built-in whisper model state (sky.8).
  const [sttModelState, setSttModelState] = React.useState<string>("");
  const [sttModelDownloading, setSttModelDownloading] = React.useState(false);
  const [sttModelPct, setSttModelPct] = React.useState(0);
  const downloadSttModel = React.useCallback(async () => {
    const bridge = window.skyDesktop;
    if (!bridge?.sttDownloadModel) {
      setSttModelState(t("sky.sttModelDesktopOnly"));
      return;
    }
    setSttModelState("");
    setSttModelDownloading(true);
    setSttModelPct(0);
    const off = bridge.onSttDownloadProgress?.((info) => {
      if (info.total > 0) setSttModelPct(Math.min(100, Math.round((info.received / info.total) * 100)));
    });
    try {
      const res = await bridge.sttDownloadModel({});
      if (res?.ok && res.path) {
        setSttModelState(t("sky.sttModelReady"));
        void update({ sttModelPath: res.path });
      } else {
        setSttModelState(res?.detail || t("sky.sttFailed"));
      }
    } catch (err) {
      setSttModelState(err instanceof Error ? err.message : t("sky.sttFailed"));
    } finally {
      off?.();
      setSttModelDownloading(false);
    }
  }, [t, update]);

  return (
    <div className="space-y-3">
      <section className="sky-card">
        <header className="sky-card-head">
          <Eye size={16} />
          <div>
            <h3 className="text-[13px] font-semibold text-foreground">{t("sky.title")}</h3>
            <p className="text-[11px] leading-relaxed text-[var(--muted-foreground)]">{t("sky.tagline")}</p>
          </div>
        </header>

        {!isSkyDesktop() ? (
          <p className="sky-notice">{t("sky.desktopOnly")}</p>
        ) : (
          <>
            <div className="sky-row">
              <span className="text-[12px]">{t("sky.enable")}</span>
              <Switch
                checked={settings.enabled}
                onCheckedChange={(v) => {
                  void update({ enabled: v });
                  void skyDesktop()?.setOverlayVisible(v);
                }}
                aria-label={t("sky.enable")}
              />
            </div>
            {helperState ? <p className="sky-hint" data-testid="sky-helper-state">{helperState}</p> : null}

            <div className="sky-field">
              <Label className="text-[12px]">{t("sky.mode")}</Label>
              <select
                className="sky-select"
                value={settings.mode}
                onChange={(e) => void update({ mode: e.target.value as SkyMode })}
                aria-label={t("sky.mode")}
              >
                {MODES.map((m) => (
                  <option key={m} value={m}>{t(`sky.mode.${m}` as never)}</option>
                ))}
              </select>
            </div>

            {modelSelect(t("sky.plannerModel"), "planner", settings.providerId, settings.modelId, true)}
            {modelSelect(t("sky.groundingModel"), "grounding", settings.groundingProviderId, settings.groundingModelId, true)}
            {modelSelect(t("sky.deciderModel"), "decider", settings.deciderProviderId, settings.deciderModelId, true)}

            <div className="sky-grid">
              <div className="sky-field">
                <Label className="text-[12px]">{t("sky.maxSteps")}</Label>
                <Input
                  type="number" min={1} max={200}
                  value={settings.maxSteps}
                  onChange={(e) => void update({ maxSteps: Math.max(1, Number(e.target.value) || 25) })}
                />
              </div>
              <div className="sky-field">
                <Label className="text-[12px]">{t("sky.tokenBudget")}</Label>
                <Input
                  type="number" min={1000} step={1000}
                  value={settings.maxTokensBudget}
                  onChange={(e) => void update({ maxTokensBudget: Math.max(1000, Number(e.target.value) || 50000) })}
                />
              </div>
              <div className="sky-field">
                <Label className="text-[12px]">{t("sky.stepTimeout")}</Label>
                <Input
                  type="number" min={5} max={300}
                  value={Math.round(settings.stepTimeoutMs / 1000)}
                  onChange={(e) => void update({ stepTimeoutMs: Math.max(5, Number(e.target.value) || 60) * 1000 })}
                />
              </div>
            </div>

            <div className="sky-row">
              <div>
                <p className="text-[12px]">{t("sky.confirmations")}</p>
                <p className="sky-hint">{t("sky.confirmationsDesc")}</p>
              </div>
              <Switch checked={settings.confirmations} onCheckedChange={(v) => void update({ confirmations: v })} aria-label={t("sky.confirmations")} />
            </div>
            <div className="sky-row">
              <div>
                <p className="text-[12px]">{t("sky.shell")}</p>
                <p className="sky-hint">{t("sky.shellDesc")}</p>
              </div>
              <Switch checked={settings.shellAllowed} onCheckedChange={(v) => void update({ shellAllowed: v })} aria-label={t("sky.shell")} />
            </div>

            <div className="sky-field">
              <Label className="text-[12px]">{t("sky.sttBackend")}</Label>
              <select
                className="sky-select"
                value={settings.sttBackend}
                onChange={(e) => void update({ sttBackend: e.target.value as SttBackend })}
                aria-label={t("sky.sttBackend")}
              >
                <option value="web">{t("sky.stt.web")}</option>
                <option value="builtin">{t("sky.stt.builtin")}</option>
                <option value="local">{t("sky.stt.local")}</option>
                <option value="cloud">{t("sky.stt.cloud")}</option>
              </select>
              <p className="sky-hint">{t(noticeKey as never)}</p>
            </div>
            {settings.sttBackend === "builtin" ? (
              <div className="sky-field">
                <Label className="text-[12px]">{t("sky.sttModel")}</Label>
                <Input
                  value={settings.sttModelPath}
                  onChange={(e) => void update({ sttModelPath: e.target.value })}
                  placeholder="ggml-large-v3-turbo-q5_0.bin"
                  dir="ltr"
                />
                <div className="sky-row" style={{ marginTop: 8 }}>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={sttModelDownloading}
                    onClick={() => void downloadSttModel()}
                  >
                    {sttModelDownloading
                      ? t("sky.sttModelDownloading") + (sttModelPct ? ` ${sttModelPct}%` : "")
                      : t("sky.sttModelDownload")}
                  </Button>
                  {sttModelState ? <p className="sky-hint">{sttModelState}</p> : null}
                </div>
                <p className="sky-hint">{t("sky.sttModelHint")}</p>
              </div>
            ) : null}
            <div className="sky-grid">
              <div className="sky-field">
                <Label className="text-[12px]">{t("sky.sttLanguage")}</Label>
                <Input value={settings.sttLanguage} onChange={(e) => void update({ sttLanguage: e.target.value })} />
              </div>
              {settings.sttBackend === "local" ? (
                <div className="sky-field">
                  <Label className="text-[12px]">{t("sky.sttLocalUrl")}</Label>
                  <Input value={settings.sttLocalUrl} onChange={(e) => void update({ sttLocalUrl: e.target.value })} dir="ltr" />
                </div>
              ) : null}
            </div>

            <div className="sky-field">
              <Label className="text-[12px]">{t("sky.privateApp")}</Label>
              <Input value={settings.privateApp} onChange={(e) => void update({ privateApp: e.target.value })} dir="ltr" />
              <p className="sky-hint">{t("sky.privateAppDesc")}</p>
            </div>
            <div className="sky-grid">
              <div className="sky-field">
                <Label className="text-[12px]">{t("sky.allowlist")}</Label>
                <textarea
                  className="sky-textarea" rows={2} dir="ltr"
                  defaultValue={settings.allowlist.join("\n")}
                  key={settings.allowlist.join("\n")}
                  onBlur={(e) => void update({ allowlist: linesToList(e.target.value) })}
                />
              </div>
              <div className="sky-field">
                <Label className="text-[12px]">{t("sky.blocklist")}</Label>
                <textarea
                  className="sky-textarea" rows={2} dir="ltr"
                  defaultValue={settings.blocklist.join("\n")}
                  key={settings.blocklist.join("\n")}
                  onBlur={(e) => void update({ blocklist: linesToList(e.target.value) })}
                />
              </div>
            </div>

            <div className="sky-row">
              <div>
                <p className="text-[12px]">{t("sky.mcp")}</p>
                <p className="sky-hint">{t("sky.mcpDesc")}</p>
              </div>
              <Switch checked={settings.mcpEnabled} onCheckedChange={(v) => void update({ mcpEnabled: v })} aria-label={t("sky.mcp")} />
            </div>

            <p className="sky-notice">
              <ShieldCheck size={13} /> {t("sky.dataNotice")}
            </p>
          </>
        )}
      </section>

      {isSkyDesktop() ? (
        <section className="sky-card" data-testid="sky-updates-card">
          <header className="sky-card-head">
            <h3 className="text-[13px] font-semibold text-foreground">{t("sky.updates.title")}</h3>
          </header>
          <p className="sky-hint" data-testid="sky-update-state">
            {upd.current ? `${t("sky.updates.version")} ${upd.current} — ` : ""}
            {updText}
            {upd.state === "ready" && upd.version ? ` (v${upd.version})` : ""}
          </p>
          {upd.state === "error" ? (
            <a
              className="sky-hint underline underline-offset-2"
              data-testid="sky-update-manual"
              href="https://github.com/tomasrakpos/OpenHarnex/releases/latest"
              target="_blank"
              rel="noreferrer"
            >
              {t("sky.updates.manualLink")}
            </a>
          ) : null}
          {upd.state === "error" && (upd.technical ?? upd.detail) ? (
            <details className="sky-hint" data-testid="sky-update-technical">
              <summary>{t("sky.updates.errorTechnical")}</summary>
              <code dir="ltr" style={{ fontSize: 11, wordBreak: "break-word" }}>
                {upd.technical ?? upd.detail}
              </code>
            </details>
          ) : null}
          <div className="sky-row">
            <Button
              type="button" size="sm" variant="secondary"
              data-testid="sky-check-updates"
              disabled={updBusy || upd.state === "checking" || upd.state === "downloading"}
              onClick={checkUpdates}
            >
              {updBusy ? t("sky.updates.checking") : t("sky.updates.check")}
            </Button>
            {upd.state === "ready" ? (
              <Button
                type="button" size="sm"
                data-testid="sky-install-update"
                disabled={updBusy}
                onClick={installUpdate}
              >
                {t("sky.updates.install")}
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      <section className="sky-card">
        <header className="sky-card-head">
          <h3 className="text-[13px] font-semibold text-foreground">{t("sky.auditLog")}</h3>
          <Button
            type="button" variant="ghost" size="sm"
            onClick={() => {
              void clearSkyAudit().then(() => setAudit([]));
              toast.success(t("sky.clearAudit"));
            }}
          >
            <Trash2 size={13} /> {t("sky.clearAudit")}
          </Button>
        </header>
        {audit.length === 0 ? (
          <p className="sky-hint">—</p>
        ) : (
          <ul className="sky-audit">
            {audit.map((entry) => (
              <li key={entry.id} className="sky-audit-row">
                <span className="sky-audit-time">{new Date(entry.at).toLocaleTimeString()}</span>
                <span className="sky-audit-tool">{entry.tool}</span>
                <span className="sky-audit-target">{entry.target}</span>
                <span className="sky-audit-result">{entry.result}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
