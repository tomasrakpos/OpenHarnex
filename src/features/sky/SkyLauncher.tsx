// In-app entry point for SkyHarness. Renders nothing on the web (the
// desktop bridge is absent there) and nothing while disabled, so the
// existing OpenHarnex UI is byte-for-byte unchanged for web users.
import * as React from "react";
import { ScanEye } from "lucide-react";
import { useT } from "@/lib/i18n";
import { isSkyDesktop, skyDesktop } from "./desktopBridge";
import { useSkyStore } from "./store";
import "./sky.css";

export function SkyLauncher() {
  const t = useT();
  const enabled = useSkyStore((s) => s.settings.enabled);
  if (!isSkyDesktop() || !enabled) return null;
  return (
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
  );
}
