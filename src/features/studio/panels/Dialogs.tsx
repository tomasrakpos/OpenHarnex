import { Braces, Copy, Download, FileArchive, FileCode2, History, Monitor, Package, Smartphone, Tablet } from "lucide-react";
import { collectDocIconKeys, ensureIconKeys } from "../engine/iconRegistry";
import * as React from "react";
import { toast } from "sonner";
import { serializeDocument, updateSettings } from "../engine/document";
import { exportComponent, exportSite } from "../engine/render";
import { deviceWidth } from "../canvas/fit";
import { sanitizeCustomHtml } from "../canvas/Canvas";
import { useStudioT } from "../i18n";
import { addVersion, listVersions, loadVersion, type VersionRow } from "../state/persistence";
import { useStudioStore } from "../state/store";
import { Row, SmallButton, TextInput, ColorInput, SelectInput } from "../ui/controls";
import type { Breakpoint } from "../engine/types";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

function safeName(name: string): string {
  return name.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").toLowerCase() || "site";
}

async function download(content: Blob | string, filename: string, mime = "text/plain") {
  const { saveAs } = await import("file-saver");
  saveAs(typeof content === "string" ? new Blob([content], { type: mime }) : content, filename);
}

// ---------------------------------------------------------------------------
export function PreviewDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useStudioT();
  const doc = useStudioStore((s) => s.doc);
  const [device, setDevice] = React.useState<Breakpoint>(useStudioStore.getState().breakpoint);
  const [nonce, setNonce] = React.useState(0);
  const [iconsReady, setIconsReady] = React.useState(0);
  React.useEffect(() => {
    if (!open) return;
    let alive = true;
    void ensureIconKeys(collectDocIconKeys(doc)).then(() => {
      if (alive) setIconsReady((n) => n + 1);
    });
    return () => {
      alive = false;
    };
  }, [doc, open]);
  const html = React.useMemo(() => (open ? exportSite(doc, sanitizeCustomHtml).singleFile : ""), [doc, open, nonce, iconsReady]); // eslint-disable-line react-hooks/exhaustive-deps
  const width = device === "base" ? "100%" : `${deviceWidth(doc.settings, device)}px`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="hx-theme flex h-[92dvh] w-[min(1400px,calc(100vw-2rem))] max-w-none flex-col gap-3 sm:w-[min(1400px,calc(100vw-2rem))]" aria-describedby={undefined}>
        <div className="flex flex-wrap items-center gap-3 pr-10">
          <DialogTitle className="text-[15px] font-semibold">{t("studio.preview.title")}</DialogTitle>
          <Tabs value={device} onValueChange={(v) => setDevice(v as Breakpoint)}>
            <TabsList aria-label="Device" className="[&_[role=tab]]:min-h-7 [&_[role=tab]]:px-2.5 [&_[role=tab]]:py-1 [&_[role=tab]]:text-[11.5px]">
              <TabsTrigger value="base">
                <Monitor className="size-3.5" />
                <span>{t("studio.bp.base")}</span>
              </TabsTrigger>
              <TabsTrigger value="tablet">
                <Tablet className="size-3.5" />
                <span>{t("studio.bp.tablet")}</span>
              </TabsTrigger>
              <TabsTrigger value="mobile">
                <Smartphone className="size-3.5" />
                <span>{t("studio.bp.mobile")}</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>
          {device !== "base" ? (
            <span className="font-mono text-[11px] tabular-nums text-[var(--muted-foreground)]">
              {deviceWidth(doc.settings, device)}px
            </span>
          ) : null}
          <SmallButton onClick={() => setNonce((n) => n + 1)}>↻</SmallButton>
          <span className="text-[11.5px] text-[var(--muted-foreground)]">{t("studio.preview.note")}</span>
        </div>
        <div className="studio-canvas-bg flex min-h-0 flex-1 justify-center overflow-auto rounded-[14px] p-3">
          {/* Opaque-origin sandbox: user JS runs here, isolated from the app (no cookies, storage or DOM access). */}
          <iframe
            key={nonce}
            title={t("studio.preview.title")}
            sandbox="allow-scripts allow-forms allow-popups allow-modals"
            referrerPolicy="no-referrer"
            srcDoc={html}
            className="h-full rounded-[8px] bg-white shadow-lg"
            style={{ width, maxWidth: "100%", border: 0 }}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
export function ExportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useStudioT();
  const doc = useStudioStore((s) => s.doc);
  const selection = useStudioStore((s) => s.selection);
  const selected = selection.length === 1 && selection[0] !== doc.rootId ? doc.nodes[selection[0]!] : undefined;
  const base = safeName(doc.name);

  const zip = async () => {
    await ensureIconKeys(collectDocIconKeys(doc));
    const bundle = exportSite(doc, sanitizeCustomHtml);
    const { default: JSZip } = await import("jszip");
    const archive = new JSZip();
    archive.file("index.html", bundle.html);
    archive.file("styles.css", bundle.css);
    archive.file("script.js", bundle.js);
    archive.file("harnex-project.json", serializeDocument(doc));
    await download(await archive.generateAsync({ type: "blob" }), `${base}.zip`);
  };
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("studio.export.copied"));
    } catch {
      toast.error("Clipboard unavailable");
    }
  };

  const Option = ({ icon, title, desc, onClick }: { icon: React.ReactNode; title: string; desc: string; onClick: () => void }) => (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-3 rounded-[14px] border border-[var(--border)] bg-[var(--surface-1)] p-3 text-start transition-all hover:-translate-y-px hover:border-[var(--primary)] hover:shadow-sm"
    >
      <span className="grid size-9 place-items-center rounded-[10px] bg-[var(--primary-soft)] text-[var(--primary)]">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold">{title}</span>
        <span className="block text-[11.5px] text-[var(--muted-foreground)]">{desc}</span>
      </span>
      <Download className="size-4 text-[var(--muted-foreground)]" />
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="hx-theme gap-3">
        <DialogTitle className="text-[16px] font-semibold">{t("studio.export.title")}</DialogTitle>
        <DialogDescription>{t("studio.export.honesty")}</DialogDescription>
        <div className="grid gap-2 sm:grid-cols-2">
          <Option icon={<FileArchive className="size-4" />} title={t("studio.export.zip")} desc={t("studio.export.zipDesc")} onClick={() => void zip()} />
          <Option
            icon={<FileCode2 className="size-4" />}
            title={t("studio.export.single")}
            desc={t("studio.export.singleDesc")}
            onClick={() =>
              void ensureIconKeys(collectDocIconKeys(doc)).then(() => download(exportSite(doc, sanitizeCustomHtml).singleFile, `${base}.html`, "text/html"))
            }
          />
          <Option
            icon={<Braces className="size-4" />}
            title={t("studio.export.json")}
            desc={t("studio.export.jsonDesc")}
            onClick={() => void download(serializeDocument(doc), `${base}.harnex.json`, "application/json")}
          />
          {selected ? (
            <Option
              icon={<Package className="size-4" />}
              title={`${t("studio.export.component")}: ${selected.name}`}
              desc={t("studio.export.componentDesc")}
              onClick={() => {
                void ensureIconKeys(collectDocIconKeys(doc)).then(() => {
                  const out = exportComponent(doc, selected.id, sanitizeCustomHtml);
                  // Inline the animation-trigger runtime when the subtree uses
                  // JS-gated animations so the file works standalone (M7 parity).
                  const script = out.js ? `\n<script>\n${out.js}\n</script>\n` : "";
                  void download(`<!-- ${selected.name} — Harnex Studio component -->\n<style>\n${out.css}\n</style>\n${out.html}\n${script}`, `${safeName(selected.name)}.html`, "text/html");
                });
              }}
            />
          ) : null}
        </div>
        {selected ? (
          <div className="flex gap-2">
            <SmallButton
              onClick={() =>
                void ensureIconKeys(collectDocIconKeys(doc)).then(() => copy(exportComponent(doc, selected.id, sanitizeCustomHtml).html))
              }
            >
              <Copy className="size-3" /> {t("studio.export.copyHtml")}
            </SmallButton>
            <SmallButton
              onClick={() =>
                void ensureIconKeys(collectDocIconKeys(doc)).then(() => copy(exportComponent(doc, selected.id, sanitizeCustomHtml).css))
              }
            >
              <Copy className="size-3" /> {t("studio.export.copyCss")}
            </SmallButton>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
export function SettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useStudioT();
  const doc = useStudioStore((s) => s.doc);
  const commit = useStudioStore.getState().commit;
  const [versions, setVersions] = React.useState<Omit<VersionRow, "json">[]>([]);
  const refresh = React.useCallback(() => {
    void listVersions(doc.id).then(setVersions).catch(() => setVersions([]));
  }, [doc.id]);
  React.useEffect(() => {
    if (open) refresh();
  }, [open, refresh]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="hx-theme gap-4">
        <DialogTitle className="text-[16px] font-semibold">{t("studio.settings.title")}</DialogTitle>
        <div className="space-y-2.5">
          <Row label={t("studio.settings.siteTitle")} className="grid-cols-[150px_minmax(0,1fr)]">
            <TextInput value={doc.settings.title} onCommit={(v) => commit((d) => updateSettings(d, { title: v }))} ariaLabel={t("studio.settings.siteTitle")} />
          </Row>
          <Row label={t("studio.settings.tabletMax")} className="grid-cols-[150px_minmax(0,1fr)]">
            <TextInput value={String(doc.settings.tabletMax)} numeric onCommit={(v) => commit((d) => updateSettings(d, { tabletMax: parseInt(v, 10) }))} ariaLabel={t("studio.settings.tabletMax")} />
          </Row>
          <Row label={t("studio.settings.mobileMax")} className="grid-cols-[150px_minmax(0,1fr)]">
            <TextInput value={String(doc.settings.mobileMax)} numeric onCommit={(v) => commit((d) => updateSettings(d, { mobileMax: parseInt(v, 10) }))} ariaLabel={t("studio.settings.mobileMax")} />
          </Row>
          <Row label={t("studio.settings.background")} className="grid-cols-[150px_minmax(0,1fr)]">
            <ColorInput value={doc.settings.bodyBackground} onCommit={(v) => commit((d) => updateSettings(d, { bodyBackground: v }))} ariaLabel={t("studio.settings.background")} />
          </Row>
          <Row label={t("studio.settings.font")} className="grid-cols-[150px_minmax(0,1fr)]">
            <SelectInput
              value={doc.settings.fontFamily}
              ariaLabel={t("studio.settings.font")}
              onChange={(v) => commit((d) => updateSettings(d, { fontFamily: v }))}
              options={[
                { value: '"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif', label: "Inter" },
                { value: "ui-sans-serif, system-ui, -apple-system, sans-serif", label: "System UI" },
                { value: "Georgia, 'Times New Roman', serif", label: "Serif" },
                { value: '"Vazirmatn Variable", Vazirmatn, Tahoma, sans-serif', label: "Vazirmatn" },
              ]}
            />
          </Row>
        </div>
        <div className="space-y-2 border-t border-[var(--border)] pt-3">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[13px] font-semibold">
              <History className="size-4" /> {t("studio.settings.versions")}
            </span>
            <SmallButton
              tone="primary"
              onClick={() => void addVersion(useStudioStore.getState().doc, t("studio.settings.versionManual")).then(refresh)}
            >
              {t("studio.settings.saveVersion")}
            </SmallButton>
          </div>
          {versions.length === 0 ? <p className="text-[12px] text-[var(--muted-foreground)]">{t("studio.settings.noVersions")}</p> : null}
          <div className="max-h-56 space-y-1 overflow-y-auto">
            {versions.map((v) => (
              <div key={v.id} className="flex items-center gap-2 rounded-[10px] bg-[var(--surface-2)] px-2.5 py-1.5 text-[12px]">
                <span className="min-w-0 flex-1 truncate">
                  {new Date(v.createdAt).toLocaleString()} · <span className="text-[var(--muted-foreground)]">{v.label}</span>
                </span>
                <SmallButton
                  onClick={async () => {
                    const restored = await loadVersion(v.id);
                    if (!restored) return;
                    const current = useStudioStore.getState().doc;
                    await addVersion(current, t("studio.settings.restoreBefore"));
                    commit(() => ({ ...restored, id: current.id, name: current.name, createdAt: current.createdAt, updatedAt: Date.now() }));
                    toast.success(t("studio.settings.versionRestored"));
                    refresh();
                  }}
                >
                  {t("studio.settings.restore")}
                </SmallButton>
              </div>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
