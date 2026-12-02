import {
  ArrowLeft,
  Check,
  CloudOff,
  Download,
  FilePlus2,
  FolderOpen,
  Keyboard,
  Loader2,
  PanelLeft,
  PanelRight,
  Play,
  Redo2,
  Settings2,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { createDocument, parseDocument, renameDocument } from "../engine/document";
import { useStudioT } from "../i18n";
import { deleteProject, listProjects, loadProject, rememberLastProject, saveProject, type ProjectRow } from "../state/persistence";
import { useStudioStore } from "../state/store";
import { cn } from "@/lib/utils";

export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2];

export function stepZoom(dir: 1 | -1): void {
  const s = useStudioStore.getState();
  const next = dir > 0 ? ZOOM_STEPS.find((z) => z > s.zoom + 0.001) : [...ZOOM_STEPS].reverse().find((z) => z < s.zoom - 0.001);
  if (next) s.setZoom(next);
}

function IconBtn({
  label,
  onClick,
  disabled,
  active,
  children,
  className,
}: {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  active?: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "grid size-8 shrink-0 place-items-center rounded-[8px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--hx-hover)] hover:text-foreground disabled:pointer-events-none disabled:opacity-35 [&_svg]:size-4",
        active && "bg-[var(--primary-soft)] text-[var(--primary)] hover:bg-[var(--primary-soft)] hover:text-[var(--primary)]",
        className,
      )}
    >
      {children}
    </button>
  );
}

function Divider() {
  return <span className="mx-0.5 hidden h-5 w-px shrink-0 bg-[var(--border)] sm:block" aria-hidden />;
}

function useDismiss(open: boolean, close: () => void, ref: React.RefObject<HTMLElement | null>) {
  React.useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && close();
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key);
    };
  }, [open, close, ref]);
}

function SaveIndicator() {
  const t = useStudioT();
  const status = useStudioStore((s) => s.saveStatus);
  const icon =
    status === "saving" ? <Loader2 className="size-3 animate-spin" /> : status === "saved" ? <Check className="size-3" /> : status === "error" ? <CloudOff className="size-3" /> : <span className="size-1.5 rounded-full bg-current" />;
  return (
    <span
      className={cn(
        "hidden items-center gap-1 whitespace-nowrap text-[11.5px] md:inline-flex",
        status === "error" ? "text-[var(--destructive)]" : status === "unsaved" ? "text-[var(--warning)]" : "text-[var(--muted-foreground)]",
      )}
      role="status"
      aria-live="polite"
    >
      {icon}
      {t(`studio.save.${status}`)}
    </span>
  );
}

function ProjectMenu({ onSettings }: { onSettings: () => void }) {
  const t = useStudioT();
  const [open, setOpen] = React.useState(false);
  const [projects, setProjects] = React.useState<Omit<ProjectRow, "json">[]>([]);
  const ref = React.useRef<HTMLDivElement | null>(null);
  const fileRef = React.useRef<HTMLInputElement | null>(null);
  const currentId = useStudioStore((s) => s.doc.id);
  const close = React.useCallback(() => setOpen(false), []);
  useDismiss(open, close, ref);

  const refresh = () => void listProjects().then(setProjects).catch(() => setProjects([]));
  const switchTo = async (load: () => Promise<ReturnType<typeof createDocument> | null>) => {
    // Flush the current project first so nothing is lost on switch.
    await saveProject(useStudioStore.getState().doc).catch(() => undefined);
    const next = await load();
    if (!next) return;
    await saveProject(next);
    rememberLastProject(next.id);
    useStudioStore.getState().load(next);
    setOpen(false);
  };

  return (
    <div ref={ref} className="relative">
      <IconBtn
        label={t("studio.projects")}
        active={open}
        onClick={() => {
          if (!open) refresh();
          setOpen((v) => !v);
        }}
      >
        <FolderOpen />
      </IconBtn>
      {open ? (
        <div className="glass-card absolute start-0 top-10 z-[95] w-[min(18rem,calc(100vw-1rem))] rounded-[10px] p-1.5 shadow-lg" role="menu">
          <div className="flex gap-1 p-1">
            <button
              type="button"
              className="flex flex-1 items-center justify-center gap-1.5 rounded-[8px] bg-[var(--primary)] px-2 py-1.5 text-[12px] font-medium text-[var(--primary-foreground)] hover:brightness-110"
              onClick={() => void switchTo(async () => createDocument(t("studio.untitled")))}
            >
              <FilePlus2 className="size-3.5" /> {t("studio.newProject")}
            </button>
            <button
              type="button"
              className="flex items-center gap-1.5 rounded-[8px] px-2 py-1.5 text-[12px] text-[var(--muted-foreground)] hover:bg-[var(--hx-hover)] hover:text-foreground"
              onClick={() => fileRef.current?.click()}
            >
              <Upload className="size-3.5" /> {t("studio.importJson")}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                try {
                  if (file.size > 5_000_000) throw new Error("file too large");
                  const parsed = parseDocument(await file.text());
                  // Imported projects get a fresh id so they never overwrite an existing one.
                  const fresh = { ...parsed, id: createDocument().id, createdAt: Date.now(), updatedAt: Date.now() };
                  await switchTo(async () => fresh);
                  toast.success(t("studio.imported"));
                } catch (err) {
                  toast.error(`${t("studio.importFailed")}: ${err instanceof Error ? err.message : String(err)}`);
                }
              }}
            />
          </div>
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-start text-[12.5px] text-foreground hover:bg-[var(--hx-hover)] sm:hidden"
            onClick={() => {
              setOpen(false);
              onSettings();
            }}
          >
            <Settings2 className="size-3.5 text-[var(--muted-foreground)]" /> {t("studio.settings")}
          </button>
          <div className="my-1 h-px bg-[var(--border)]" />
          <div className="max-h-72 overflow-y-auto">
            {projects.length === 0 ? <p className="px-2.5 py-2 text-[12px] text-[var(--muted-foreground)]">{t("studio.noProjects")}</p> : null}
            {projects.map((p) => (
              <div
                key={p.id}
                className={cn("group flex items-center gap-1 rounded-[8px] pe-1", p.id === currentId ? "bg-[var(--primary-soft)]" : "hover:bg-[var(--hx-hover)]")}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="min-w-0 flex-1 px-2.5 py-1.5 text-start"
                  onClick={() => p.id !== currentId && void switchTo(() => loadProject(p.id))}
                >
                  <span className={cn("block truncate text-[12.5px]", p.id === currentId && "font-semibold text-[var(--primary)]")}>{p.name}</span>
                  <span className="block text-[10.5px] text-[var(--muted-foreground)]">{new Date(p.updatedAt).toLocaleString()}</span>
                </button>
                {p.id !== currentId ? (
                  <button
                    type="button"
                    aria-label={t("studio.deleteProject")}
                    title={t("studio.deleteProject")}
                    className="grid size-7 place-items-center rounded-[8px] text-[var(--muted-foreground)] opacity-0 hover:bg-[var(--destructive-soft)] hover:text-[var(--destructive)] focus:opacity-100 group-hover:opacity-100"
                    onClick={async () => {
                      if (!window.confirm(t("studio.deleteConfirm"))) return;
                      await deleteProject(p.id);
                      refresh();
                    }}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ProjectName() {
  const t = useStudioT();
  const name = useStudioStore((s) => s.doc.name);
  const [draft, setDraft] = React.useState(name);
  React.useEffect(() => setDraft(name), [name]);
  const commit = () => {
    const v = draft.trim();
    if (v && v !== name) useStudioStore.getState().commit((d) => renameDocument(d, v));
    else setDraft(name);
  };
  return (
    <input
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          setDraft(name);
          requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
        }
      }}
      aria-label={t("studio.rename")}
      maxLength={80}
      className="w-[min(220px,22vw)] min-w-[72px] truncate rounded-[6px] bg-transparent px-1.5 py-1 text-[13px] font-medium text-foreground outline-none transition-colors hover:bg-[var(--hx-hover)] focus:bg-[var(--hx-hover)]"
    />
  );
}

export function Toolbar({
  onClose,
  onFit: _onFit,
  onPreview,
  onExport,
  onSettings,
  leftOpen,
  rightOpen,
  onToggleLeft,
  onToggleRight,
}: {
  onClose: () => void;
  /** Kept for API compatibility; zoom/fit now live in the canvas ViewportBar. */
  onFit?: () => void;
  onPreview: () => void;
  onExport: () => void;
  onSettings: () => void;
  leftOpen: boolean;
  rightOpen: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
}) {
  const t = useStudioT();
  const canUndo = useStudioStore((s) => s.past.length > 0 && !s.aiDraft);
  const canRedo = useStudioStore((s) => s.future.length > 0 && !s.aiDraft);
  const [showKeys, setShowKeys] = React.useState(false);
  const keysRef = React.useRef<HTMLDivElement | null>(null);
  const closeKeys = React.useCallback(() => setShowKeys(false), []);
  useDismiss(showKeys, closeKeys, keysRef);
  const s = useStudioStore.getState();

  return (
    <header className="relative z-[4] flex h-12 shrink-0 items-center gap-1 border-b border-[var(--border)] bg-[var(--surface-1)] px-1.5 sm:px-2">
      <IconBtn label={t("studio.close")} onClick={onClose}>
        <ArrowLeft className="rtl:rotate-180" />
      </IconBtn>
      <IconBtn label={t("studio.panel.left")} active={leftOpen} onClick={onToggleLeft}>
        <PanelLeft className="rtl:-scale-x-100" />
      </IconBtn>
      <Divider />
      <span className="hidden whitespace-nowrap ps-1 text-[12.5px] text-[var(--muted-foreground)] xl:inline">{t("studio.title")}</span>
      <span className="hidden text-[12.5px] text-[var(--faint)] xl:inline" aria-hidden>
        /
      </span>
      <ProjectMenu onSettings={onSettings} />
      <ProjectName />
      <SaveIndicator />

      <div className="min-w-0 flex-1" />

      <div className="hidden items-center sm:flex">
        <IconBtn label={`${t("studio.undo")} (⌘Z)`} onClick={s.undo} disabled={!canUndo}>
          <Undo2 className="rtl:-scale-x-100" />
        </IconBtn>
        <IconBtn label={`${t("studio.redo")} (⇧⌘Z)`} onClick={s.redo} disabled={!canRedo}>
          <Redo2 className="rtl:-scale-x-100" />
        </IconBtn>
        <Divider />
      </div>
      <div ref={keysRef} className="relative hidden md:block">
        <IconBtn label={t("studio.shortcuts")} active={showKeys} onClick={() => setShowKeys((v) => !v)}>
          <Keyboard />
        </IconBtn>
        {showKeys ? (
          <div className="glass-card absolute end-0 top-10 z-[95] w-80 rounded-[10px] p-3 text-[12px] leading-relaxed text-[var(--muted-foreground)] shadow-lg">
            <div className="mb-1 font-semibold text-foreground">{t("studio.shortcuts")}</div>
            {t("studio.shortcutsList")
              .split(" · ")
              .map((line) => (
                <div key={line}>{line}</div>
              ))}
          </div>
        ) : null}
      </div>
      <IconBtn label={t("studio.settings")} onClick={onSettings} className="hidden sm:grid">
        <Settings2 />
      </IconBtn>
      <button
        type="button"
        onClick={onPreview}
        title={t("studio.preview")}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--surface-1)] px-2 text-[12.5px] font-medium text-foreground transition-colors hover:bg-[var(--hx-hover)] sm:ms-1 sm:px-2.5"
      >
        <Play className="size-3.5" />
        <span className="sr-only sm:not-sr-only">{t("studio.preview")}</span>
      </button>
      <button
        type="button"
        onClick={onExport}
        title={t("studio.export")}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] bg-[var(--primary)] px-2 text-[12.5px] font-semibold text-[var(--primary-foreground)] shadow-sm transition-[filter] hover:brightness-110 active:brightness-95 sm:ms-1 sm:px-3"
      >
        <Download className="size-3.5" />
        <span className="sr-only sm:not-sr-only">{t("studio.export")}</span>
      </button>
      <Divider />
      <IconBtn label={t("studio.panel.right")} active={rightOpen} onClick={onToggleRight}>
        <PanelRight className="rtl:-scale-x-100" />
      </IconBtn>
    </header>
  );
}
