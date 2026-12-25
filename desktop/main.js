// OpenHarnex desktop shell (Electron).
// Loads the existing Vite build (`dist/`) unchanged over a secure
// `app://` protocol. No UI is forked or rewritten; the same React app runs
// in a sandboxed, context-isolated window. SkyHarnex adds only:
// - this main process, the preload bridge, the floating overlay window,
// - the native helper client (C#), the optional loopback MCP server.
// Updates (sky.9+): electron-updater against the GitHub Release feed —
// background download, notification, install on quit or user click.
const { app, BrowserWindow, dialog, ipcMain, nativeImage, protocol, screen, shell, Tray, Menu, Notification, session } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { HelperClient } = require("./helperClient");
const { startMcpServer } = require("./mcpServer");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
};

function distDir() {
  if (app.isPackaged) return path.join(process.resourcesPath, "dist");
  return path.join(__dirname, "..", "dist");
}

function iconPath() {
  const packed = process.resourcesPath ? path.join(process.resourcesPath, "icon.png") : "";
  if (packed && fs.existsSync(packed)) return packed;
  return path.join(__dirname, "icon.png");
}

/** Serve the Vite build over app:// with SPA fallback to index.html. */
function serveAppProtocol() {
  protocol.handle("app", async (request) => {
    const url = new URL(request.url);
    const root = distDir();
    let rel = decodeURIComponent(url.pathname || "/");
    if (rel === "/" || rel === "") rel = "/index.html";
    // Strip the overlay hash route: app://app/index.html#sky-overlay stays index.
    let filePath = path.join(root, rel);
    if (!filePath.startsWith(root)) {
      return new Response("forbidden", { status: 403 });
    }
    try {
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile()) throw new Error("not a file");
    } catch {
      // SPA fallback (client-side routes), but keep real 404s for assets tidy.
      if (path.extname(rel)) return new Response("not found", { status: 404 });
      filePath = path.join(root, "index.html");
    }
    const ext = path.extname(filePath).toLowerCase();
    const buf = await fs.promises.readFile(filePath);
    return new Response(buf, {
      status: 200,
      headers: {
        "content-type": MIME[ext] || "application/octet-stream",
        "cache-control": "no-cache",
      },
    });
  });
}

let mainWindow = null;
let overlayWindow = null;
let tray = null;
let helper = null;
let mcpServer = null;
let quitting = false;

function windowOptions(extra = {}) {
  return {
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
    icon: iconPath(),
    ...extra,
  };
}

function createMainWindow() {
  mainWindow = new BrowserWindow(
    windowOptions({
      width: 1320,
      height: 860,
      minWidth: 900,
      minHeight: 600,
      title: "OpenHarnex",
      autoHideMenuBar: true,
      show: false,
    }),
  );
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("app://")) return { action: "deny" };
    // OAuth popups (Supabase authorize / Google accounts) belong in the
    // dedicated auth window so the redirect callback can come back here.
    if (isOAuthUrl(url)) {
      openOAuthWindow(url);
      return { action: "deny" };
    }
    void shell.openExternal(url).catch(() => undefined);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("app://")) {
      event.preventDefault();
      void shell.openExternal(url).catch(() => undefined);
    }
  });
  mainWindow.on("close", (event) => {
    if (!quitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
  void mainWindow.loadURL("app://app/index.html");
  return mainWindow;
}

/** Overlay top-center anchor: always hug the top edge of the work area
 * (fixed y). The window must never live in the middle of the screen —
 * BrowserWindow defaults to center when no x/y is given. */
function overlayTopCenter(width, height) {
  const workArea = screen.getPrimaryDisplay().workArea;
  const x = Math.round(workArea.x + (workArea.width - width) / 2);
  const y = workArea.y + 16;
  return { x: Math.max(workArea.x, x), y };
}

/**
 * Electron denies EVERY permission by default — including the microphone,
 * which is why voice typing could never record a single sample (the STT
 * layer then threw "No speech was heard. Hold push-to-talk…").
 * Allow ONLY microphone access, and ONLY for our own app:// windows;
 * everything else stays denied.
 */
function setupPermissionHandlers() {
  const isOwnApp = (webContents) => {
    try {
      return Boolean(webContents?.getURL?.().startsWith("app://"));
    } catch {
      return false;
    }
  };
  const isMicrophone = (permission) =>
    permission === "media" || permission === "audioCapture";

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const permit = isOwnApp(webContents) && isMicrophone(permission);
    console.log(
      `[sky] permission request "${permission}" from ${isOwnApp(webContents) ? "own window" : "foreign window"} -> ${permit ? "ALLOWED" : "denied"}`,
    );
    callback(permit);
  });
  // Chromium's pre-flight check for getUserMedia({ audio: true }) arrives
  // as "media" before the prompt path above; both must agree.
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    if (!webContents) return false;
    return isOwnApp(webContents) && isMicrophone(permission);
  });
}

function createOverlayWindow() {
  if (overlayWindow) return overlayWindow;
  const chip = { width: 152, height: 152 };
  const pos = overlayTopCenter(chip.width, chip.height);
  overlayWindow = new BrowserWindow(
    windowOptions({
      // Starts at the closed-logo size; the renderer resizes it per state
      // (chip / bar / panel) via sky:set-overlay-size.
      width: chip.width,
      height: chip.height,
      x: pos.x,
      y: pos.y,
      frame: false,
      transparent: true,
      // REQUIRED for transparent windows on Windows (Electron docs):
      // without an explicit fully-transparent backgroundColor the
      // default '#FFF' window surface fails layered compositing and the
      // floating bar renders as a solid BLACK box instead of floating.
      backgroundColor: "#00000000",
      resizable: false,
      movable: true,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      // The bar must not steal focus when it appears; the user clicks into
      // it to type. It becomes focusable only through that click.
      focusable: true,
      show: false,
      title: "SkyHarnex",
    }),
  );
  overlayWindow.setAlwaysOnTop(true, "screen-saver");
  // Note: no OS-level backdrop (acrylic/mica) — Windows draws it behind the
  // whole rectangular window shape, which turned the logo-only surface into
  // a visible rounded tile. Instead the desktop overlay renders the same
  // material in its cheaper frost path (see SkyOverlay GLASS_PROPS_DESKTOP).
  // setContentProtection (WDA_EXCLUDEFROMCAPTURE) is deliberately NOT
  // called: on Windows it can break transparent-window compositing and
  // the floating bar renders black (observed on Windows 11). The helper
  // already masks the top-center strip defensively in captures, so the
  // privacy goal is preserved without it.
  overlayWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  overlayWindow.on("closed", () => {
    overlayWindow = null;
  });
  void overlayWindow.loadURL("app://app/index.html#sky-overlay");
  return overlayWindow;
}

function setOverlayVisible(visible) {
  const win = createOverlayWindow();
  if (visible) {
    win.showInactive();
  } else {
    win.hide();
  }
  return visible;
}

/** Overlay window sizes per state (logo chip / slim bar / quick-settings
 * panel). The window hugs its content so the transparent frame never blocks
 * more of the desktop than the visible UI. */
const OVERLAY_SIZES = {
  // The chip window is roomy on purpose: the 3D logo's coloured bloom is a
  // ~130px soft ring and must have air around it instead of being clipped
  // by a 96px window. The transparent pixels pass clicks straight through.
  chip: { width: 152, height: 152 },
  bar: { width: 300, height: 72 },
  panel: { width: 338, height: 500 },
};

function setOverlaySize(size) {
  const win = overlayWindow;
  if (!win || win.isDestroyed()) return;
  const dims = OVERLAY_SIZES[size] || OVERLAY_SIZES.chip;
  const bounds = win.getBounds();
  const workArea = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y }).workArea;
  let x = bounds.x;
  let y = workArea ? workArea.y + 16 : bounds.y;
  if (workArea) {
    x = Math.round(workArea.x + (workArea.width - dims.width) / 2);
    x = Math.max(workArea.x, Math.min(x, workArea.x + Math.max(0, workArea.width - dims.width)));
  }
  win.setBounds({ x, y, width: dims.width, height: dims.height });
}

function createTray() {
  const icon = nativeImage.createFromPath(iconPath());
  tray = new Tray(icon.isEmpty() ? icon : icon.resize({ width: 32, height: 32 }));
  const menu = Menu.buildFromTemplate([
    {
      label: "Open OpenHarnex",
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
      },
    },
    {
      label: "Toggle SkyHarnex bar",
      click: () => {
        const win = createOverlayWindow();
        if (win.isVisible()) win.hide();
        else win.showInactive();
      },
    },
    {
      label: "Quit OpenHarnex",
      click: () => {
        quitting = true;
        app.quit();
      },
    },
  ]);
  tray.setToolTip("OpenHarnex · SkyHarnex");
  tray.setContextMenu(menu);
  tray.on("click", () => {
    if (mainWindow?.isVisible()) mainWindow.hide();
    else mainWindow?.show();
  });
}

// ── Built-in voice typing: on-demand whisper model download (sky.8) ──
// Downloads a ggml model (default: large-v3-turbo-q5_0, ~547 MB) into the
// per-user SkyHarnex data dir. The user may instead point the settings at
// their own ggml file (BYOM) and skip this entirely. Progress is pushed to
// the renderer so the settings panel can show a live bar.
const https = require("node:https");
const DEFAULT_STT_MODEL_URL =
  "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin";

function sttModelDir() {
  return path.join(app.getPath("userData"), "models");
}

function downloadSttModel(payload) {
  const url = typeof payload?.url === "string" && payload.url.startsWith("https://") ? payload.url : DEFAULT_STT_MODEL_URL;
  const dest = path.join(sttModelDir(), path.basename(new URL(url).pathname) || "ggml-model.bin");
  fs.mkdirSync(sttModelDir(), { recursive: true });
  return new Promise((resolve, reject) => {
    const emit = (info) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send("sky:stt-download-progress", info);
      }
    };
    const fail = (err) => {
      try {
        fs.rmSync(dest + ".part", { force: true });
      } catch {
        /* nothing to clean */
      }
      reject(err);
    };
    const get = (follow, hops) => {
      https
        .get(follow, (res) => {
          if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 5) {
            res.resume();
            get(res.headers.location, hops + 1);
            return;
          }
          if (res.statusCode !== 200) {
            res.resume();
            fail(new Error(`download failed: HTTP ${res.statusCode}`));
            return;
          }
          const total = Number(res.headers["content-length"] || 0);
          let received = 0;
          let lastEmit = 0;
          const out = fs.createWriteStream(dest + ".part");
          res.on("data", (chunk) => {
            received += chunk.length;
            const now = Date.now();
            if (now - lastEmit > 400) {
              lastEmit = now;
              emit({ received, total, dest });
            }
          });
          res.pipe(out);
          out.on("finish", () => {
            out.close(() => {
              try {
                fs.renameSync(dest + ".part", dest);
              } catch (err) {
                fail(err instanceof Error ? err : new Error("rename failed"));
                return;
              }
              emit({ received, total, dest, done: true });
              resolve({ ok: true, path: dest, bytes: received });
            });
          });
          out.on("error", fail);
          res.on("error", fail);
        })
        .on("error", fail);
    };
    get(url, 0);
  });
}

function registerIpc() {
  ipcMain.handle("sky:capture", async (_event, opts) => {
    if (!helper?.available) return null;
    try {
      return await helper.capture(opts || {});
    } catch {
      return null;
    }
  });
  ipcMain.handle("sky:windows", async () => {
    if (!helper?.available) return [];
    try {
      return (await helper.windows()) || [];
    } catch {
      return [];
    }
  });
  ipcMain.handle("sky:execute", async (_event, action) => {
    if (!action || typeof action.kind !== "string") return { ok: false, detail: "invalid action" };
    if (!helper?.available) return { ok: false, detail: "native helper not available" };
    try {
      const result = await helper.execute(action);
      return { ok: true, detail: result?.detail || undefined };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : "execute failed" };
    }
  });
  ipcMain.handle("sky:request-kill-switch", async () => {
    // Renderer Stop button / agent.stop(): latch the native helper's stop
    // flag immediately so nothing already queued gets injected.
    try {
      await helper?.kill();
    } catch {
      /* helper gone or not built yet — nothing queued to drop */
    }
    return { ok: true };
  });
  ipcMain.handle("sky:ping-helper", async () => {
    if (!helper?.available) return { ok: false, detail: "native helper not found (SkyHelper.exe)" };
    try {
      const result = await helper.ping();
      return { ok: true, version: result?.version };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : "helper unreachable" };
    }
  });
  // ── Built-in voice typing (sky.8) ─────────────────────────────────
  ipcMain.handle("sky:stt-load", async (_event, payload) => {
    if (!helper?.available) return { ok: false, detail: "native helper not found (SkyHelper.exe)" };
    try {
      return { ok: true, ...(await helper.sttLoad(payload || {})) };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : "stt load failed" };
    }
  });
  ipcMain.handle("sky:stt-transcribe", async (_event, payload) => {
    if (!helper?.available) return { ok: false, detail: "native helper not found (SkyHelper.exe)" };
    try {
      return { ok: true, ...(await helper.sttTranscribe(payload || {})) };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : "stt transcribe failed" };
    }
  });
  ipcMain.handle("sky:stt-download", async (_event, payload) => {
    try {
      return await downloadSttModel(payload || {});
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : "download failed" };
    }
  });
  ipcMain.handle("sky:set-overlay-visible", (_event, visible) => setOverlayVisible(Boolean(visible)));
  // Registered since sky.11: without this handler the renderer's
  // setOverlaySize() invoke always rejected ("No handler registered"),
  // so the window never grew beyond the 96x86 chip and the bar/panel
  // content was clipped. This is the root cause of "the floating window
  // is inside a box that cuts it off".
  ipcMain.handle("sky:set-overlay-size", (_event, size) => {
    setOverlaySize(typeof size === "string" ? size : "chip");
    return true;
  });
  // In-app update surface (sky.12): the settings panel shows the live
  // state and offers manual check / install-and-restart.
  ipcMain.handle("sky:get-update-status", () => ({ ...updateState, current: app.getVersion() }));
  ipcMain.handle("sky:check-updates", async () => {
    if (!autoUpdaterRef) {
      const detail = app.isPackaged ? "updater unavailable" : "dev build — updates run in the installed app";
      setUpdateState({ state: "unsupported", detail });
      return { ...updateState, current: app.getVersion() };
    }
    try {
      await autoUpdaterRef.checkForUpdates();
    } catch (err) {
      setUpdateState({ state: "error", ...summarizeUpdaterError(err) });
    }
    return { ...updateState, current: app.getVersion() };
  });
  ipcMain.handle("sky:install-update", () => {
    if (!autoUpdaterRef || updateState.state !== "ready") return false;
    setImmediate(() => autoUpdaterRef.quitAndInstall(false, true));
    return true;
  });
  // Click-through: transparent areas of the overlay window pass clicks to
  // the app beneath (navbar / credits menu); hover is forwarded so the
  // renderer can re-enable capture over the icon and the boxes.
  ipcMain.handle("sky:set-overlay-clickthrough", (_event, enabled) => {
    const win = overlayWindow;
    if (!win || win.isDestroyed()) return false;
    if (enabled) win.setIgnoreMouseEvents(true, { forward: true });
    else win.setIgnoreMouseEvents(false);
    return true;
  });
  ipcMain.handle("sky:open-oauth", (_event, url) => {
    if (typeof url === "string" && /^https?:\/\//.test(url)) openOAuthWindow(url);
  });
}

/**
 * Desktop OAuth (Google via Supabase). The renderer calls
 * signInWithOAuth({ redirectTo: "openharnex://auth/callback",
 * skipBrowserRedirect: true }) and opens the returned URL here, in a
 * child window sharing the default session. When Google/Supabase redirect
 * back to our callback URL we forward the full URL to the renderer (which
 * exchanges the PKCE code / sets the session) and close the auth window.
 * Main never parses or stores tokens beyond forwarding the callback URL
 * once to the app's own window.
 */
let authWindow = null;

const OAUTH_CALLBACK_PREFIXES = ["openharnex://", "app://app/auth/callback"];

function isOAuthUrl(url) {
  return (
    typeof url === "string" &&
    (url.includes("/auth/v1/authorize") || url.includes("accounts.google.com"))
  );
}

function handleAuthNavigation(win, targetUrl) {
  if (!targetUrl) return false;
  if (!OAUTH_CALLBACK_PREFIXES.some((p) => targetUrl.startsWith(p))) return false;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("sky:oauth-callback", targetUrl);
  }
  try {
    win.close();
  } catch {
    /* already closing */
  }
  return true;
}

function openOAuthWindow(url) {
  if (authWindow && !authWindow.isDestroyed()) {
    authWindow.focus();
    return;
  }
  authWindow = new BrowserWindow({
    width: 540,
    height: 660,
    parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
    title: "Sign in — OpenHarnex",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const win = authWindow;
  win.webContents.on("will-navigate", (event, targetUrl) => {
    if (handleAuthNavigation(win, targetUrl)) event.preventDefault();
  });
  win.webContents.on("will-redirect", (event, targetUrl) => {
    if (handleAuthNavigation(win, targetUrl)) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (targetUrl && /^https?:\/\//.test(targetUrl)) void win.loadURL(targetUrl);
    return { action: "deny" };
  });
  win.on("closed", () => {
    if (authWindow === win) authWindow = null;
  });
  void win.loadURL(url);
}

const gotLock = app.requestSingleInstanceLock();

// ── In-app updates (sky.9, visible UI sky.12) ──────────────────────
// Feed: the GitHub Release that windows-build.yml publishes (latest.yml +
// installers + blockmap live there as assets). Flow: check 30s after
// launch and every 4h → download in the background → notification →
// install on quit (auto) or immediately (user click). Errors (offline,
// private repo without a token, dev runs) stay visible in settings.
let autoUpdaterRef = null;
let updateState = { state: "idle", version: null, percent: null, detail: null, technical: null };

/**
 * Boil an updater failure down to one short, secret-free line for the UI.
 * The raw message contains a full HTTP dump (headers, request ids, absolute
 * paths, stack lines) hundreds of characters long; putting that in the
 * settings panel made the card a wall of text. The full single-line text is
 * kept separately on `technical` (capped) for the collapsed details view.
 */
function summarizeUpdaterError(err) {
  const raw = String(err?.message ?? err ?? "unknown error");
  const collapsed = raw.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
  const technical = collapsed.slice(0, 600);
  // GitHub's abuse/rate-limit pages arrive as text/plain with a 4xx and a
  // huge CSP — that is the case the settings UI gets a friendly hint for.
  const status = collapsed.match(/\b(4\d\d|5\d\d)\b/);
  const githubHint = /rate.?limit|abuse|secondary limit|forbidden|nosniff.*default-src/i.test(collapsed);
  const offline = /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|socket hang up|getaddrinfo/i.test(collapsed);
  if (offline) return { detail: "net:unreachable", technical };
  if (status && githubHint) return { detail: `http:${status[1]}:github`, technical };
  if (status) return { detail: `http:${status[1]}`, technical };
  return { detail: collapsed.slice(0, 160), technical };
}

function broadcastUpdateStatus() {
  for (const win of [mainWindow, overlayWindow]) {
    try {
      win?.webContents.send("sky:update-status", { ...updateState, current: app.getVersion() });
    } catch {
      /* window closing */
    }
  }
}

function setUpdateState(patch) {
  // Clear stale failure payloads as soon as a healthy state arrives.
  const cleared = patch.state && patch.state !== "error" ? { detail: null, technical: null } : {};
  updateState = { ...updateState, ...cleared, ...patch };
  broadcastUpdateStatus();
}

function initAutoUpdates() {
  if (!app.isPackaged) return;
  let updater;
  try {
    ({ autoUpdater: updater } = require("electron-updater"));
  } catch {
    setUpdateState({ state: "error", detail: "updater module not bundled" });
    return;
  }
  autoUpdaterRef = updater;
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  // The installers are signed with an internal test certificate for now
  // (no commercial cert yet), so Windows publisher verification would
  // reject every update. Integrity is still enforced by the SHA-512 in
  // latest.yml over HTTPS; re-enable once the app ships with a real cert.
  updater.verifyUpdateCodeSignature = false;
  updater.on("checking-for-update", () => setUpdateState({ state: "checking", detail: null }));
  updater.on("update-available", (info) =>
    setUpdateState({ state: "downloading", version: info?.version ?? null, detail: null }),
  );
  updater.on("update-not-available", (info) =>
    setUpdateState({ state: "uptodate", version: info?.version ?? null, detail: null }),
  );
  updater.on("download-progress", (p) =>
    setUpdateState({ state: "downloading", percent: Math.round(p?.percent ?? 0) }),
  );
  updater.on("update-downloaded", (info) => {
    setUpdateState({ state: "ready", version: info?.version ?? null, percent: 100, detail: null });
    const fa = String(app.getLocale() || "").toLowerCase().startsWith("fa");
    try {
      const n = new Notification({
        title: fa ? "SkyHarnex — به‌روزرسانی آماده است" : "SkyHarnex — update ready",
        body: fa
          ? "نسخهٔ جدید دانلود شد. برای نصبِ همین حالا کلیک کنید، یا با بستن برنامه نصب می‌شود."
          : "The new version is downloaded. Click to restart and install now — or it installs when you quit.",
      });
      n.on("click", () => updater.quitAndInstall(false, true));
      n.show();
    } catch {
      /* notification unavailable — autoInstallOnAppQuit still applies */
    }
  });
  updater.on("error", (err) => {
    const { detail, technical } = summarizeUpdaterError(err);
    console.warn("[sky] updater error:", detail);
    setUpdateState({ state: "error", detail, technical });
  });
  const check = () => updater.checkForUpdates().catch(() => undefined);
  setTimeout(check, 30_000);
  setInterval(check, 4 * 60 * 60 * 1000);
}
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    mainWindow?.show();
    mainWindow?.focus();
  });

  protocol.registerSchemesAsPrivileged([
    { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);

  app.whenReady().then(() => {
    app.setAppUserModelId("com.openharnex.desktop");
    serveAppProtocol();
    setupPermissionHandlers();
    helper = new HelperClient((evt) => {
      if (evt.event === "killSwitch") {
        for (const win of [overlayWindow, mainWindow]) {
          win?.webContents.send("sky:kill-switch");
        }
      }
    });
    helper.start();
    registerIpc();
    createMainWindow();
    createTray();
    initAutoUpdates();
    mcpServer = startMcpServer(helper, (msg) => {
      // Operational log only — never contains keys or screen content.
      console.log(`[sky] ${msg}`);
    });

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
      else mainWindow?.show();
    });
  });

  app.on("before-quit", () => {
    quitting = true;
    try {
      mcpServer?.close();
    } catch {
      /* noop */
    }
    try {
      if (authWindow && !authWindow.isDestroyed()) authWindow.close();
    } catch {
      /* noop */
    }
    helper?.stop();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  // A missing dist/ means the web build was not produced; fail loudly
  // instead of showing a blank window.
  app.on("ready", () => {
    if (!fs.existsSync(path.join(distDir(), "index.html"))) {
      dialog.showErrorBox(
        "OpenHarnex",
        "The web build (dist/index.html) was not found. Run `npm run build` first, then start the desktop app again.",
      );
    }
  });
}
