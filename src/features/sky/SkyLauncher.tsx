// In-app entry point for SkyHarness. There is deliberately NO floating
// button: the only entry point is the rotating 3D OpenHarnex logo itself
// (top-center), which blooms into the SkyHarness bar when clicked.
//
// - Preview builds (VITE_SKY_PREVIEW=1, browser review): the overlay —
//   logo chip first — renders inline so the UI can be reviewed.
// - Real desktop: the logo lives in the frameless overlay window (shown
//   via the tray shortcut or the Settings enable toggle); the main window
//   renders nothing, so the existing OpenHarnex UI is unchanged.
// - Web (no bridge): nothing renders.
import * as React from "react";
import { isSkyDesktop, isSkyPreview } from "./desktopBridge";
import { useSkyStore } from "./store";
import { SkyOverlay } from "./SkyOverlay";
import "./sky.css";

export function SkyLauncher() {
  const load = useSkyStore((s) => s.load);

  React.useEffect(() => {
    if (isSkyDesktop()) void load();
  }, [load]);

  // Preview is a review build: always show the logo chip (the enable flag
  // defaults off and has no toggle in this surface).
  if (isSkyPreview()) return <SkyOverlay standalone={false} />;
  return null;
}
