// Harnex Studio — native component preview modal.
//
// Renders a real preview of any catalog entry (component or template) through
// the same engine used by the canvas and exporter: the entry's default subtree
// is inserted into a throwaway document and exported to static HTML inside a
// script-free sandboxed iframe. No Babel, no remote code — the exact thing
// that will be inserted.

import * as React from "react";
import { Star, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { GlassButton } from "@/components/ui/glass-button";
import { cn } from "@/lib/utils";
import { createDocument, insertSpec } from "../engine/document";
import { escapeOnlySanitizer, type CatalogEntry } from "../engine/registry";
import { componentRuntimeCss, exportComponent } from "../engine/render";
import type { NodeSpec } from "../engine/types";
import { useStudioT } from "../i18n";
import { LucideByName } from "./LibraryPanel";

interface PreviewBundle {
  html: string;
  css: string;
}

/** Builds the static preview bundle for a NodeSpec through the real engine. */
export function buildPreviewBundle(spec: NodeSpec): PreviewBundle | null {
  try {
    const base = createDocument("preview");
    const { doc, id } = insertSpec(base, spec, base.rootId);
    const { html, css } = exportComponent(doc, id, escapeOnlySanitizer);
    return { html, css };
  } catch {
    return null;
  }
}

export function LibraryPreviewModal({
  entry,
  spec,
  favorite,
  onToggleFavorite,
  onInsert,
  onDeleteSaved,
  onClose,
}: {
  entry: CatalogEntry | null;
  spec: NodeSpec | null;
  favorite: boolean;
  onToggleFavorite: () => void;
  onInsert: () => void;
  /** Present for saved-component entries. */
  onDeleteSaved?: () => void;
  onClose: () => void;
}) {
  const t = useStudioT();
  const bundle = React.useMemo(() => (spec ? buildPreviewBundle(spec) : null), [spec]);
  const srcDoc = React.useMemo(() => {
    if (!bundle) return "";
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
${componentRuntimeCss(createDocument("preview"))}
${bundle.css}
html, body { margin: 0; padding: 0; }
body { padding: 16px; background: transparent; }
</style>
</head>
<body>
${bundle.html}
</body>
</html>`;
  }, [bundle]);

  if (!entry || !spec) return null;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[640px]">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[var(--primary-soft)] text-[var(--primary)]">
              <LucideByName name={entry.icon} className="size-[18px]" />
            </span>
            <div className="min-w-0">
              <DialogTitle className="truncate text-[15px]">{entry.label}</DialogTitle>
              <p className="truncate text-[11.5px] text-[var(--muted-foreground)]">
                {entry.description} · <span className="capitalize">{entry.category}</span>
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <GlassButton
              variant="pill"
              size="xs"
              active={favorite}
              onClick={onToggleFavorite}
              title={favorite ? t("studio.favoriteRemove") : t("studio.favoriteAdd")}
              aria-label={favorite ? t("studio.favoriteRemove") : t("studio.favoriteAdd")}
            >
              <Star className={cn("size-3.5", favorite && "fill-current")} />
            </GlassButton>
            {onDeleteSaved ? (
              <GlassButton variant="pill" size="xs" onClick={onDeleteSaved} title={t("studio.field.remove")} aria-label={t("studio.field.remove")}>
                <Trash2 className="size-3.5 text-[var(--destructive)]" />
              </GlassButton>
            ) : null}
          </div>
        </div>

        <div className="overflow-hidden rounded-[14px] border border-[var(--border)] bg-[var(--surface-2)]/60">
          {bundle ? (
            <iframe
              title={entry.label}
              sandbox="allow-same-origin"
              srcDoc={srcDoc}
              className="block h-[340px] w-full border-0 bg-transparent"
            />
          ) : (
            <p className="p-6 text-center text-[12px] text-[var(--muted-foreground)]">{t("studio.previewFailed")}</p>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-[var(--faint)]">{entry.id}</span>
          <GlassButton variant="pill" size="sm" onClick={onInsert}>
            {t("studio.insertNow")}
          </GlassButton>
        </div>
      </DialogContent>
    </Dialog>
  );
}
