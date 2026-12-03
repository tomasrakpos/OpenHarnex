import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowLeft,
  Check,
  CloudOff,
  Download,
  FilePlus2,
  FolderOpen,
  Hand,
  Keyboard,
  Loader2,
  Magnet,
  MousePointer2,
  Move,
  PanelLeft,
  PanelRight,
  Play,
  Redo2,
  Scan,
  Settings2,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { GlassButton } from "@/components/ui/glass-button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { createDocument, parseDocument, renameDocument } from "../engine/document";
import { useStudioT } from "../i18n";
import { deleteProject, listProjects, loadProject, rememberLastProject, saveProject, type ProjectRow } from "../state/persistence";
import { useStudioStore, type CanvasTool } from "../state/store";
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
        "hidden items-center gap-1 whitespace-nowrap text-[11.5px] lg:inline-flex",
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
      <AnimatePresence>
        {open ? (
          <motion.div
            key="project-menu"
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.97 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className="glass-card absolute start-0 top-10 z-[95] w-[min(18.5rem,calc(100vw-1rem))] origin-top-left rounded-2xl p-2 shadow-lg rtl:origin-top-right"
            role="menu"
          >
            <div className="flex gap-1.5 p-1">
              <GlassButton
                variant="pill"
                size="xs"
                active
                wrapClassName="flex-1"
                className="w-full justify-center"
                onClick={() => void switchTo(async () => createDocument(t("studio.untitled")))}
              >
                <FilePlus2 className="size-3.5" /> {t("studio.newProject")}
              </GlassButton>
              <button
                type="button"
                className="flex items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-[12px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--hx-hover)] hover:text-foreground"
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
                  className={cn("group flex items-center gap-1 rounded-[10px] pe-1", p.id === currentId ? "bg-[var(--primary-soft)]" : "hover:bg-[var(--hx-hover)]")}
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
                      className="grid size-7 place-items-center rounded-[8px] text-[var(--muted-foreground)] opacity-0 transition-opacity hover:bg-[var(--destructive-soft)] hover:text-[var(--destructive)] focus:opacity-100 group-hover:opacity-100"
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
          </motion.div>
        ) : null}
      </AnimatePresence>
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
      className="w-[min(190px,20vw)] min-w-[68px] truncate rounded-[8px] bg-transparent px-1.5 py-1 text-[13px] font-medium text-foreground outline-none transition-colors hover:bg-[var(--hx-hover)] focus:bg-[var(--hx-hover)]"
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
  const canvasTool = useStudioStore((s) => s.canvasTool);
  const setCanvasTool = useStudioStore((s) => s.setCanvasTool);
  const snapGrid = useStudioStore((s) => s.snapGrid);
  const setSnapGrid = useStudioStore((s) => s.setSnapGrid);
  const showOutlines = useStudioStore((s) => s.showOutlines);
  const setShowOutlines = useStudioStore((s) => s.setShowOutlines);
  const [showKeys, setShowKeys] = React.useState(false);
  const keysRef = React.useRef<HTMLDivElement | null>(null);
  const closeKeys = React.useCallback(() => setShowKeys(false), []);
  useDismiss(showKeys, closeKeys, keysRef);
  const s = useStudioStore.getState();

  return (
    <header className="relative z-[4] flex h-12 shrink-0 items-center gap-1 border-b border-[var(--border)] bg-[var(--surface-1)]/92 px-2 backdrop-blur-md">
      <GlassButton variant="icon" size="sm" title={t("studio.close")} aria-label={t("studio.close")} onClick={onClose}>
        <ArrowLeft className="size-4 rtl:rotate-180" />
      </GlassButton>
      <IconBtn label={t("studio.panel.left")} active={leftOpen} onClick={onToggleLeft}>
        <PanelLeft className="rtl:-scale-x-100" />
      </IconBtn>
      <Divider />
      <span className="hidden whitespace-nowrap ps-1 text-[12.5px] font-medium text-[var(--muted-foreground)] xl:inline">{t("studio.title")}</span>
      <span className="hidden text-[12.5px] text-[var(--faint)] xl:inline" aria-hidden>
        /
      </span>
      <ProjectMenu onSettings={onSettings} />
      <ProjectName />
      <SaveIndicator />

      <div className="min-w-0 flex-1" />

      {/* Sliding-pill Canvas Tool Switcher */}
      <div className="hidden items-center gap-1 lg:flex">
        <Tabs value={canvasTool} onValueChange={(v) => setCanvasTool(v as CanvasTool)}>
          <TabsList aria-label="Canvas tools" className="[&_[role=tab]]:min-h-7 [&_[role=tab]]:px-2.5 [&_[role=tab]]:py-1 [&_[role=tab]]:text-[11.5px]">
            <TabsTrigger value="select" title={t("studio.tool.select")}>
              <MousePointer2 className="size-3.5" />
              <span className="hidden xl:inline">Select</span>
            </TabsTrigger>
            <TabsTrigger value="move" title={t("studio.tool.move")}>
              <Move className="size-3.5" />
              <span className="hidden xl:inline">Move</span>
            </TabsTrigger>
            <TabsTrigger value="pan" title={t("studio.tool.pan")}>
              <Hand className="size-3.5" />
              <span className="hidden xl:inline">Pan</span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <IconBtn label={t("studio.tool.snap")} active={snapGrid} onClick={() => setSnapGrid(!snapGrid)}>
          <Magnet className="size-3.5" />
        </IconBtn>
        <IconBtn label={t("studio.tool.outlines")} active={showOutlines} onClick={() => setShowOutlines(!showOutlines)}>
          <Scan className="size-3.5" />
        </IconBtn>
        <Divider />
      </div>

      <div className="hidden items-center gap-0.5 sm:flex">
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
        <AnimatePresence>
          {showKeys ? (
            <motion.div
              key="keys-popover"
              initial={{ opacity: 0, y: -6, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.97 }}
              transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              className="glass-card absolute end-0 top-10 z-[95] w-80 origin-top-right rounded-2xl p-3 text-[12px] leading-relaxed text-[var(--muted-foreground)] shadow-lg rtl:origin-top-left"
            >
              <div className="mb-1 font-semibold text-foreground">{t("studio.shortcuts")}</div>
              {t("studio.shortcutsList")
                .split(" · ")
                .map((line) => (
                  <div key={line}>{line}</div>
                ))}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
      <IconBtn label={t("studio.settings")} onClick={onSettings} className="hidden sm:grid">
        <Settings2 />
      </IconBtn>
      <GlassButton variant="pill" size="sm" onClick={onPreview} title={t("studio.preview")}>
        <Play className="size-3.5" />
        <span className="sr-only sm:not-sr-only">{t("studio.preview")}</span>
      </GlassButton>
      <GlassButton variant="pill" size="sm" active onClick={onExport} title={t("studio.export")}>
        <Download className="size-3.5" />
        <span className="sr-only sm:not-sr-only">{t("studio.export")}</span>
      </GlassButton>
      <Divider />
      <IconBtn label={t("studio.panel.right")} active={rightOpen} onClick={onToggleRight}>
        <PanelRight className="rtl:-scale-x-100" />
      </IconBtn>
    </header>
  );
}
