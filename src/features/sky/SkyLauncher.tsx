// In-app entry point for SkyHarnex. Renders nothing on the web (the
// desktop bridge is absent there) and nothing while disabled, so the
// existing OpenHarnex UI is byte-for-byte unchanged for web users.
// In preview builds (VITE_SKY_PREVIEW=1) the mock bridge toggles the
// overlay inline so the UI can be reviewed in a browser.
import * as React from "react";
import { ScanEye } from "lucide-react";
import { useT } from "@/lib/i18n";
import { SKY_PREVIEW_OVERLAY_EVENT, isSkyDesktop, skyDesktop } from "./desktopBridge";
import { useSkyStore } from "./store";
import { SkyOverlay } from "./SkyOverlay";
import "./sky.css";

export function SkyLauncher() {
  const t = useT();
  const enabled = useSkyStore((s) => s.settings.enabled);
  const load = useSkyStore((s) => s.load);
  const [previewOverlay, setPreviewOverlay] = React.useState(false);

  React.useEffect(() => {
    if (isSkyDesktop()) void load();
  }, [load]);

  React.useEffect(() => {
    const onPreview = (event: Event) => {
      setPreviewOverlay(Boolean((event as CustomEvent).detail));
    };
    window.addEventListener(SKY_PREVIEW_OVERLAY_EVENT, onPreview);
    return () => window.removeEventListener(SKY_PREVIEW_OVERLAY_EVENT, onPreview);
  }, []);

  if (!isSkyDesktop() || !enabled) return null;
  return (
    <>
      <button
        type="button"
        className="sky-bar-btn"
        style={{ position: "fixed", insetInlineEnd: 16, bottom: 16, zIndex: 40, boxShadow: "0 10px 30px rgba(0,0,0,.35)" }}
        onClick={() => void skyDesktop()?.setOverlayVisible(true)}
        aria-label={t("sky.title")}
        title={t("sky.title")}
      >
        <ScanEye size={17} />
      </button>
      {/* The overlay positions itself (fixed, top-center) — see SkyOverlay. */}
      {previewOverlay ? <SkyOverlay standalone={false} /> : null}
    </>
  );
}
