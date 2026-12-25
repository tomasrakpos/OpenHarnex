// SkyHarnex preload: a minimal, typed bridge. No raw Node, no fs, no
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

const oauthListeners = new Set();

const updateStatusListeners = new Set();
ipcRenderer.on("sky:update-status", (_event, status) => {
  for (const cb of updateStatusListeners) {
    try {
      cb(status);
    } catch {
      /* listener errors must not break the bridge */
    }
  }
});

const sttProgressListeners = new Set();
ipcRenderer.on("sky:stt-download-progress", (_event, info) => {
  for (const cb of sttProgressListeners) {
    try {
      cb(info);
    } catch {
      /* listener errors must not break the bridge */
    }
  }
});
ipcRenderer.on("sky:oauth-callback", (_event, url) => {
  for (const cb of oauthListeners) {
    try {
      cb(url);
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
  requestKillSwitch: () => ipcRenderer.invoke("sky:request-kill-switch"),
  pingHelper: () => ipcRenderer.invoke("sky:ping-helper"),
  sttLoad: (payload) => ipcRenderer.invoke("sky:stt-load", payload || {}),
  sttTranscribe: (payload) => ipcRenderer.invoke("sky:stt-transcribe", payload || {}),
  sttDownloadModel: (payload) => ipcRenderer.invoke("sky:stt-download", payload || {}),
  onSttDownloadProgress: (cb) => {
    sttProgressListeners.add(cb);
    return () => sttProgressListeners.delete(cb);
  },
  setOverlayVisible: (visible) => ipcRenderer.invoke("sky:set-overlay-visible", Boolean(visible)),
  getUpdateStatus: () => ipcRenderer.invoke("sky:get-update-status"),
  checkUpdates: () => ipcRenderer.invoke("sky:check-updates"),
  installUpdate: () => ipcRenderer.invoke("sky:install-update"),
  onUpdateStatus: (cb) => {
    updateStatusListeners.add(cb);
    return () => updateStatusListeners.delete(cb);
  },
  setOverlaySize: (size) => ipcRenderer.invoke("sky:set-overlay-size", size),
  setOverlayClickThrough: (enabled) =>
    ipcRenderer.invoke("sky:set-overlay-clickthrough", Boolean(enabled)),
  onKillSwitch: (cb) => {
    killListeners.add(cb);
    return () => killListeners.delete(cb);
  },
  openOAuth: (url) => ipcRenderer.invoke("sky:open-oauth", url),
  onOAuthCallback: (cb) => {
    oauthListeners.add(cb);
    return () => oauthListeners.delete(cb);
  },
});
