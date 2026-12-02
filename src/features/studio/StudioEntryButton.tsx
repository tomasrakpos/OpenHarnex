// Composer entry point for Harnex Studio. Lives in the main bundle, so it only
// imports the tiny launcher; the workspace chunk is prefetched on hover/focus.
import { PanelsTopLeft } from "lucide-react";
import { GlassButton } from "@/components/ui/glass-button";
import { useT } from "@/lib/i18n";
import { loadStudioWorkspace, useStudioLauncher } from "@/features/studio/launcher";

let prefetched = false;
function prefetch() {
  if (prefetched) return;
  prefetched = true;
  void loadStudioWorkspace().catch(() => {
    prefetched = false;
  });
}

export function StudioEntryButton() {
  const t = useT();
  return (
    <GlassButton
      variant="pill"
      aria-label={t("studio.title")}
      title={t("studio.entryHint")}
      onPointerEnter={prefetch}
      onFocus={prefetch}
      onClick={() => useStudioLauncher.getState().setOpen(true)}
    >
      <span className="ppc-pill-ic">
        <PanelsTopLeft size={14} strokeWidth={1.8} />
      </span>
      <span className="max-[440px]:hidden">{t("studio.title")}</span>
    </GlassButton>
  );
}
