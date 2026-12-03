import { motion } from "framer-motion";
import { ArrowUpLeft, Bot, ClipboardPaste, Copy, CopyPlus, Eye, EyeOff, Group, Lock, Move, Package, Paintbrush, Scissors, Trash2, Unlock } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { toSpec, updateNode } from "../engine/document";
import { useStudioT } from "../i18n";
import { saveComponent } from "../state/persistence";
import { useStudioStore } from "../state/store";
import { cn } from "@/lib/utils";

export interface ContextMenuState {
  x: number;
  y: number;
}

export async function saveSelectionAsComponent(t: (k: string) => string): Promise<void> {
  const s = useStudioStore.getState();
  const id = s.selection[0];
  if (!id || id === s.doc.rootId) return;
  const spec = toSpec(s.doc, id);
  if (!spec) return;
  const name = window.prompt(t("studio.ctx.saveComponentPrompt"), s.doc.nodes[id]?.name ?? "Component");
  if (!name?.trim()) return;
  await saveComponent(name.trim().slice(0, 60), spec);
  window.dispatchEvent(new Event("studio:saved-components"));
  toast.success(`${t("studio.ctx.saveComponent")} ✓`);
}

export function ContextMenu({ state, onClose, onExportComponent }: { state: ContextMenuState; onClose: () => void; onExportComponent: () => void }) {
  const t = useStudioT();
  const ref = React.useRef<HTMLDivElement | null>(null);
  const selection = useStudioStore((s) => s.selection);
  const doc = useStudioStore((s) => s.doc);
  const clipboard = useStudioStore((s) => s.clipboard);
  const [pos, setPos] = React.useState({ x: state.x, y: state.y });
  const hasSel = selection.length > 0;
  const onlyRoot = selection.length === 1 && selection[0] === doc.rootId;
  const nodes = selection.map((id) => doc.nodes[id]).filter((n): n is NonNullable<typeof n> => !!n);
  const allHidden = nodes.length > 0 && nodes.every((n) => n.hidden);
  const allLocked = nodes.length > 0 && nodes.every((n) => n.locked);

  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(state.x, window.innerWidth - r.width - 8)), y: Math.max(8, Math.min(state.y, window.innerHeight - r.height - 8)) });
    el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [state.x, state.y]);

  React.useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const blur = () => onClose();
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", blur);
    };
  }, [onClose]);

  const store = useStudioStore.getState();
  const toggle = (patch: "hidden" | "locked", value: boolean) =>
    store.commit((d) => selection.reduce((acc, id) => (id === acc.rootId ? acc : updateNode(acc, id, { [patch]: value })), d));

  type Item = { icon: React.ReactNode; label: string; kbd?: string; run: () => void; disabled?: boolean; danger?: boolean } | "sep";
  const items: Item[] = [
    { icon: <Copy />, label: t("studio.ctx.copy"), kbd: "⌘C", run: store.copySelection, disabled: !hasSel || onlyRoot },
    { icon: <Scissors />, label: t("studio.ctx.cut"), kbd: "⌘X", run: store.cutSelection, disabled: !hasSel || onlyRoot },
    { icon: <ClipboardPaste />, label: t("studio.ctx.paste"), kbd: "⌘V", run: store.paste, disabled: clipboard.length === 0 },
    { icon: <CopyPlus />, label: t("studio.ctx.duplicate"), kbd: "⌘D", run: store.duplicateSelection, disabled: !hasSel || onlyRoot },
    { icon: <Paintbrush />, label: t("studio.tool.copyStyle"), run: store.copyStyle, disabled: !hasSel || onlyRoot },
    { icon: <ClipboardPaste />, label: t("studio.tool.pasteStyle"), run: store.pasteStyle, disabled: !hasSel || onlyRoot || !useStudioStore.getState().copiedStyle },
    { icon: <Move />, label: t("studio.tool.freePos"), run: store.toggleAbsolutePosition, disabled: !hasSel || onlyRoot },
    { icon: <Group />, label: t("studio.ctx.group"), kbd: "⌘G", run: store.groupSelection, disabled: !hasSel || onlyRoot },
    { icon: <ArrowUpLeft />, label: t("studio.ctx.selectParent"), kbd: "Esc", run: store.selectParent, disabled: !hasSel || onlyRoot },
    "sep",
    { icon: allHidden ? <Eye /> : <EyeOff />, label: allHidden ? t("studio.ctx.show") : t("studio.ctx.hide"), run: () => toggle("hidden", !allHidden), disabled: !hasSel || onlyRoot },
    { icon: allLocked ? <Unlock /> : <Lock />, label: allLocked ? t("studio.ctx.unlock") : t("studio.ctx.lock"), run: () => toggle("locked", !allLocked), disabled: !hasSel || onlyRoot },
    "sep",
    { icon: <Bot />, label: t("studio.ctx.ai"), run: () => store.setRightTab("ai"), disabled: !hasSel },
    { icon: <Package />, label: t("studio.ctx.saveComponent"), run: () => void saveSelectionAsComponent(t), disabled: selection.length !== 1 || onlyRoot },
    { icon: <Package />, label: t("studio.ctx.exportComponent"), run: onExportComponent, disabled: selection.length !== 1 || onlyRoot },
    "sep",
    { icon: <Trash2 />, label: t("studio.ctx.delete"), kbd: "Del", run: store.removeSelection, disabled: !hasSel || onlyRoot, danger: true },
  ];

  return (
    <motion.div
      ref={ref}
      role="menu"
      initial={{ opacity: 0, scale: 0.95, y: -4 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.96, y: -3, transition: { duration: 0.1 } }}
      transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
      className="glass-card fixed z-[95] min-w-[210px] origin-top-left rounded-[14px] p-1 shadow-lg"
      style={{ left: pos.x, top: pos.y }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }}
    >
      {items.map((item, i) =>
        item === "sep" ? (
          <div key={i} className="my-1 h-px bg-[var(--border)]" role="separator" />
        ) : (
          <button
            key={i}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              item.run();
              onClose();
            }}
            className={cn(
              "flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-1.5 text-left text-[12.5px] outline-none transition-colors disabled:opacity-35 [&_svg]:size-3.5",
              item.danger ? "text-[var(--destructive)] hover:bg-[var(--destructive-soft)] focus:bg-[var(--destructive-soft)]" : "hover:bg-[var(--surface-2)] focus:bg-[var(--surface-2)]",
            )}
          >
            {item.icon}
            <span className="flex-1">{item.label}</span>
            {item.kbd ? <kbd className="font-sans text-[10.5px] text-[var(--faint)]">{item.kbd}</kbd> : null}
          </button>
        ),
      )}
    </motion.div>
  );
}
