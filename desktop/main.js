// OpenHarnex desktop shell (Electron).
// Loads the existing Vite build (`dist/`) unchanged over a secure
// `app://` protocol. No UI is forked or rewritten; the same React app runs
// in a sandboxed, context-isolated window. SkyHarnex adds only:
// - this main process, the preload bridge, the floating overlay window,
// - the native helper client (C#), the optional loopback MCP server.
// No auto-update in v1 (attack surface kept minimal, deliberate).
const { app, BrowserWindow, dialog, ipcMain, nativeImage, protocol, shell, Tray, Menu } = require("electron");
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

function createOverlayWindow() {
  if (overlayWindow) return overlayWindow;
  overlayWindow = new BrowserWindow(
    windowOptions({
      // Starts at the closed-logo size; the renderer resizes it per state
      // (chip / bar / panel) via sky:set-overlay-size.
      width: 96,
      height: 86,
      frame: false,
      transparent: true,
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
  // Exclude the bar from screen captures (Windows: WDA_EXCLUDEFROMCAPTURE).
  try {
    overlayWindow.setContentProtection(true);
  } catch {
    /* older Electron/Windows: bar may appear in helper captures — the
       renderer's change gate treats the bar region as UI chrome; the
       helper also masks the top-center strip defensively. */
  }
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
  chip: { width: 96, height: 86 },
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
  if (workArea) {
    x = Math.round(workArea.x + (workArea.width - dims.width) / 2);
    x = Math.max(workArea.x, Math.min(x, workArea.x + Math.max(0, workArea.width - dims.width)));
  }
  win.setBounds({ x, y: bounds.y, width: dims.width, height: dims.height });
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
  ipcMain.handle("sky:set-overlay-visible", (_event, visible) => setOverlayVisible(Boolean(visible)));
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
