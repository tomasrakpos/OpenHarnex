// SkyHarness preload: a minimal, typed bridge. No raw Node, no fs, no
// ipcRenderer exposure — only the exact calls the renderer agent needs.
const { contextBridge, ipcRenderer } = require("electron");

const killListeners = new Set();
ipcRenderer.on("sky:kill-switch", () => {
  for (const cb of killListeners) {
    try {
      cb();
    } catch {
      /* listener errors must not break the bridge */
    }
  }
});

contextBridge.exposeInMainWorld("skyDesktop", {
  isDesktop: true,
  capture: (opts) => ipcRenderer.invoke("sky:capture", opts || {}),
  listWindows: () => ipcRenderer.invoke("sky:windows"),
  execute: (action) => ipcRenderer.invoke("sky:execute", action),
  pingHelper: () => ipcRenderer.invoke("sky:ping-helper"),
  setOverlayVisible: (visible) => ipcRenderer.invoke("sky:set-overlay-visible", Boolean(visible)),
  onKillSwitch: (cb) => {
    killListeners.add(cb);
    return () => killListeners.delete(cb);
  },
});
