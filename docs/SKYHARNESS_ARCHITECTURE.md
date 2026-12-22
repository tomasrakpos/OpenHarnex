# SkyHarness architecture

```
┌──────────────────────── Electron main (desktop/main.js) ────────────────────────┐
│  app:// protocol → dist/ (existing OpenHarnex build, sandboxed renderer)        │
│  Overlay BrowserWindow (frameless, always-on-top, setContentProtection)         │
│  Tray · single-instance · no auto-update · HelperClient · MCP (127.0.0.1 opt.)  │
└───────────────▲──────────────────────────────────────────▲───────────────────────┘
        contextBridge (preload.js)              JSON lines │ stdin/stdout
┌───────────────┴──────────────────────────────────────────┴───────────────────────┐
│ Renderer (existing OpenHarnex + additive sky/*)                                  │
│  Agent loop ── streamChat() ──► user's provider (vault keys stay in renderer)    │
│  Safety gate · kill switch · approval UI · STT · Dexie sky* tables (additive)    │
└───────────────────────────────────────────────────────────────────────────────── ┘
┌──────────────────────── SkyHelper.exe (C#, net8.0-windows) ──────────────────────┐
│  Per-Monitor-V2 screenshot + password masking · UIA tree/invoke · SendInput      │
│  unicode typing · windows/clipboard · WH_KEYBOARD_LL Esc×2 hook                  │
└───────────────────────────────────────────────────────────────────────────────── ┘
```

## Provider bridge (deliberate choice)

The agent loop runs **in the renderer** and reuses OpenHarnex's existing
`streamChat()` — format detection (OpenAI/Anthropic/Gemini/Custom), the
AES-GCM vault (`getProviderKey`), proxy fallback and retries included.
Keys are decrypted in memory by the existing vault code and handed
straight to that call; they never cross IPC, are never stored twice, and
the main process never sees them.

Rejected alternative: decrypt in renderer, pass the key per-request over
IPC to Main and fetch there. It widens the blast radius (key in two
processes, crash/log scrubbing) with no capability gain, because the
renderer fetch path already works under Electron.

## Agent loop (`src/features/sky/agent.ts`)

observe (helper capture, password-masked) → **change gate** (96×60 gray
thumbnail diff: plan only when the screen changed or the 2 s heartbeat
elapsed — a static screen skips the planner call and its image tokens)
→ planner JSON (schema-validated in `types.ts`; free text never
executes) → safety gate (`safety.ts`) → optional confirmation UI /
grounding / decider → execute via preload → audit + repeat. Limits:
max steps, token budget, overall deadline, steering messages mid-run,
instant abort. Guide/Dry-run deny all mutating kinds at the gate and
record `would` steps. Stop aborts the model call and latches the
native helper's kill flag (`requestKillSwitch` → helper `kill`), so
queued input cannot fire after the user hits stop.

Model roles: a vision+tools model runs single-model. A text-only planner
is paired with a separate vision grounding model. No vision model anywhere
→ hard error (`noVisionModel`), never a blind run. Local endpoints
(Ollama/LM Studio/vLLM/llama.cpp via base URLs) work because they are just
providers in OpenHarnex.

## Modes

- **guide** (default): show-only; mutating actions are gated to `would`.
- **dry-run**: plan only, same gate, `would` records.
- **background**: helper tries UIA Invoke/Select/Toggle at the point
  (`needs-focus` otherwise); the agent escalates only after approval.
- **drive**: real `SendInput` mouse/keyboard.

## Persistence

Additive Dexie v2 tables `skyTasks`, `skySteps`, `skyAudit` in the
existing `apiset-pro` database; settings in the existing `meta` table
under `skySettings`. No migration touches existing stores. History is
separate from chats; screenshots are not stored (steps + audit only).

## Overlay window

The frameless overlay loads `app://app/index.html#sky-overlay`; the
renderer bootstrap (`src/main.tsx`) renders `<SkyOverlay standalone />`
for that hash route instead of the chat shell. The main window renders
the unchanged OpenHarnex app (with `SkyLauncher` returning `null`
outside preview builds). Window sizes per state (chip/bar/panel) are set
via `sky:set-overlay-size`; the bar uses `setContentProtection(true)`.

## STT

Three backends (`stt.ts`), all wired in the bar's push-to-talk:
`web` (Web Speech API in the overlay window — independent from OpenHarnex
chat voice input, which is untouched), `local` (MediaRecorder clip →
Whisper-compatible loopback server, offline), `cloud` (MediaRecorder clip
→ OpenAI-compatible `/audio/transcriptions` with the user's own provider
key from the vault). Destination is displayed before use; silence is an
explicit error, never an empty "answer".

## MCP (optional, feature-flagged)

`desktop/mcpServer.js`: HTTP on `127.0.0.1:8917`, bearer token
(`SKY_MCP_TOKEN`, ≥32 chars) required, disabled otherwise. Exposes
`POST /observe`, `POST /act`, `GET /tools`. It is a minimal JSON surface
named after MCP tools, not a full streamable-HTTP MCP implementation —
documented deviation, see MAPPING.

## Packaging

Electron + electron-builder NSIS (per-user, Start Menu/Desktop shortcuts,
uninstaller, Add/Remove entry) and portable. Branding is centralized in
`src/features/sky/brand.ts`; artifacts are
`SkyHarness-Setup-<version>.exe` / `SkyHarness-Portable-<version>.exe`
with `<version>` = `1.0.0-sky.2`, plus `SHA256SUMS.txt` generated in CI.
No auto-update in v1. Clicks/scroll/drags map normalized frame
coordinates onto the last capture rect (window or screen) so input lands
correctly on multi-monitor setups and non-maximized windows.
