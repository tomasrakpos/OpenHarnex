// SkyHarnex brand: single source of truth for display names and ids.
// Change names here only; every other file imports from this module.
export const SKY_BRAND = {
  /** Desktop product name (the app). */
  product: "OpenHarnex",
  /** Feature name (the computer-use agent). */
  feature: "SkyHarnex",
  /** Electron appId / NSIS id. */
  appId: "com.openharnex.desktop",
  /** Installer file stem: `<installerStem>-Setup-<version>.exe`. */
  installerStem: "SkyHarnex",
  /** Portable file stem: `<installerStem>-Portable-<version>.exe`. */
  portableStem: "SkyHarnex",
  /** IPC namespace exposed by the preload bridge. */
  ipcNamespace: "skyDesktop",
} as const;

export type SkyBrand = typeof SKY_BRAND;
