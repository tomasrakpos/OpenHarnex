// Optional local MCP-style server for SkyHarness.
// Binds ONLY to 127.0.0.1 and requires a bearer token (SKY_MCP_TOKEN env,
// 32+ chars). Exposes POST /observe and POST /act so other agents
// (OpenCode/Claude Code/Codex) can drive the same helper. Disabled by
// default: no token → no server. This is a small JSON HTTP surface, not a
// full MCP streamable-HTTP implementation; see docs/SKYHARNESS_ARCHITECTURE.md.
const http = require("node:http");

function startMcpServer(helper, log) {
  const token = process.env.SKY_MCP_TOKEN || "";
  if (token.length < 32) {
    log("MCP disabled (set SKY_MCP_TOKEN with 32+ chars to enable)");
    return null;
  }
  if (!helper.available) {
    log("MCP disabled (native helper not found)");
    return null;
  }

  const server = http.createServer((req, res) => {
    const send = (status, obj) => {
      const body = JSON.stringify(obj);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(body);
    };
    if (req.headers.authorization !== `Bearer ${token}`) {
      send(401, { error: "unauthorized" });
      return;
    }
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) req.destroy();
    });
    req.on("end", async () => {
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        send(400, { error: "bad json" });
        return;
      }
      try {
        if (req.method === "POST" && req.url === "/observe") {
          const frame = await helper.capture(body);
          send(200, { frame });
        } else if (req.method === "POST" && req.url === "/act") {
          if (!body.action || typeof body.action !== "object" || typeof body.action.kind !== "string") {
            send(400, { error: "action.kind required" });
            return;
          }
          // Same action kinds the helper accepts — anything else is refused
          // here instead of reaching the native layer. NOTE: the renderer's
          // full safety gate (confirmations, blocklist, risky-name floor) is
          // NOT applied on this path; the bearer token is an explicit local
          // trust opt-in (see docs/SKYHARNESS_SECURITY.md).
          const ALLOWED = new Set([
            "observe", "wait", "click", "double_click", "right_click", "type",
            "key", "scroll", "drag", "open_app", "focus_window", "launch_url",
            "read_clipboard", "write_clipboard", "say", "done", "ask_user",
          ]);
          if (!ALLOWED.has(body.action.kind)) {
            send(400, { error: "unknown action kind" });
            return;
          }
          const result = await helper.execute(body.action, body);
          send(200, { result });
        } else if (req.method === "GET" && req.url === "/tools") {
          send(200, {
            tools: [
              { name: "observe", description: "Capture the target window (password-masked)" },
              { name: "act", description: "Execute one validated SkyHarness action" },
            ],
          });
        } else {
          send(404, { error: "not found" });
        }
      } catch (err) {
        send(500, { error: err instanceof Error ? err.message : "error" });
      }
    });
  });

  server.listen(8917, "127.0.0.1", () => log("MCP listening on 127.0.0.1:8917"));
  return server;
}

module.exports = { startMcpServer };
