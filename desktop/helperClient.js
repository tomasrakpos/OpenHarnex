// SkyHarnex native-helper client.
// Spawns SkyHelper.exe (C#) and speaks newline-delimited JSON on
// stdin/stdout. Requests are correlated by id; unsolicited lines
// ({event:"killSwitch"}) are routed to onEvent subscribers.
// The helper never receives API keys — only schema-validated actions
// and capture options from the renderer agent.
const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");

class HelperClient {
  constructor(onEvent) {
    this.proc = null;
    this.buffer = "";
    this.pending = new Map();
    this.seq = 0;
    this.onEvent = onEvent || (() => undefined);
    this.exePath = this.resolveExe();
  }

  resolveExe() {
    const candidates = [
      // Packaged: extraResources/helper/SkyHelper.exe
      process.resourcesPath ? path.join(process.resourcesPath, "helper", "SkyHelper.exe") : "",
      // Dev: build output next to this file
      path.join(__dirname, "helper-publish", "SkyHelper.exe"),
      path.join(__dirname, "helper", "bin", "Release", "net8.0-windows", "win-x64", "publish", "SkyHelper.exe"),
      path.join(
        __dirname,
        "helper",
        "bin",
        "Release",
        "net8.0-windows",
        "win-x64",
        "SkyHelper.exe",
      ),
    ];
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) return candidate;
    }
    return candidates[1];
  }

  get available() {
    return Boolean(this.exePath && fs.existsSync(this.exePath));
  }

  start() {
    if (this.proc || !this.available) return;
    this.proc = spawn(this.exePath, [], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk) => this.onData(chunk));
    this.proc.stderr.on("data", () => undefined); // helper logs stay off the UI; never contains secrets
    this.proc.on("exit", () => {
      this.proc = null;
      for (const { reject } of this.pending.values()) reject(new Error("helper exited"));
      this.pending.clear();
    });
  }

  stop() {
    if (this.proc) {
      try {
        this.proc.stdin.end();
      } catch {
        /* noop */
      }
      this.proc.kill();
      this.proc = null;
    }
  }

  onData(chunk) {
    this.buffer += chunk;
    let idx;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.event) {
        this.onEvent(msg);
        continue;
      }
      const entry = this.pending.get(msg.id);
      if (!entry) continue;
      this.pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.result ?? null);
      else entry.reject(new Error(msg.error || "helper error"));
    }
  }

  call(cmd, payload, timeoutMs = 30000) {
    this.start();
    if (!this.proc) return Promise.reject(new Error("native helper not found"));
    const id = ++this.seq;
    const line = JSON.stringify({ id, cmd, ...(payload || {}) });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`helper timeout on ${cmd}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.proc.stdin.write(line + "\n");
    });
  }

  ping() {
    return this.call("ping", {}, 5000);
  }

  kill() {
    // Latch the helper's stop flag (drops any queued type/key/scroll/drag).
    // Quiet by design: the helper does NOT emit the killSwitch event for a
    // kill the caller asked for, so there is no echo loop.
    return this.call("kill", {}, 5000);
  }

  capture(opts) {
    return this.call("capture", opts || {}, 30000);
  }

  windows() {
    return this.call("windows", {}, 10000);
  }

  execute(action, opts) {
    return this.call("execute", { action, ...(opts || {}) }, 30000);
  }

  // Built-in voice typing (sky.8): whisper inside the helper. Model loads
  // can take a few seconds on cold start; transcribe is per-chunk.
  sttLoad(payload) {
    return this.call("stt.load", payload || {}, 120000);
  }

  sttTranscribe(payload) {
    return this.call("stt.transcribe", payload || {}, 120000);
  }
}

module.exports = { HelperClient };
