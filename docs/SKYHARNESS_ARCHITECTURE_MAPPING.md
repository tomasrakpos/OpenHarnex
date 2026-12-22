# SkyHarness — Freefall → OpenHarnex architecture mapping

Reference: [Freefall](https://github.com/walidboulanouar/freefall) (MIT,
Copyright (c) 2026 Freefall contributors). Concepts below were studied and
**reimplemented in TypeScript/C# for SkyHarness**; no Freefall source code
is copied into this repository. Where a Freefall idea is directly
reflected, it is noted as "concept adopted".

## 1. What was taken from Freefall (concept level)

| Freefall concept | Source in Freefall | SkyHarness implementation |
|---|---|---|
| Planner loop: newest frame → context → stream model → parse commands → dispatch in order → wait for screen reaction → next turn | `src/freefall/brain/loop.py` (2604 lines) | `src/features/sky/agent.ts`: observe → plan (streamChat) → validate → safety → act → settle → repeat. Single dispatcher, in-order, with step/token/timeout budgets. |
| Command grammar with strict validation; prose lines ignored; caps on wait/type length | `src/freefall/commands.py` | Replaced by a **JSON action schema** (`src/features/sky/types.ts`, zod-validated). Only schema-validated actions execute; free text is never executed. Same caps (max wait, max type chars). |
| Change-gated capture: keep frame only when it differs enough or heartbeat elapsed; 96×60 gray thumbnail, mean-abs-diff | `src/freefall/capture/gate.py` | `src/features/sky/safety.ts` `ChangeGate`: same thumbnail-diff idea on downscaled grayscale (canvas), same threshold/heartbeat semantics. Wired in the agent observe step: while the screen is static the planner call is skipped (≤2 s heartbeat) — no identical frames resent. |
| Safety gate order: hard deny → always-confirm → decider risk score → risky-name floor; low score never overrides deny/confirm | `src/freefall/safety/gate.py` (2356 lines) | `src/features/sky/safety.ts` `gateAction()`: deny rules (shell pipe-to-shell, `sudo`, destructive combos), confirm rules (delete/quit/close/send combos, newline in type), risky-word floor (EN + FA + ES/FR/DE/PT/RU/AR/HI/ZH/JA/KO lists, concept adopted from `decide/local.py`), optional remote decider score with offline fallback. |
| Kill switch: Esc twice within 1 s stops everything, releases held input | `src/freefall/safety/killswitch.py` | `KillSwitch` class (same 1 s window semantics) + native `WH_KEYBOARD_LL` Esc×2 hook in SkyHelper (emits `killSwitch` → main → renderers) + overlay Stop button / in-app stop (`requestKillSwitch` → helper `kill`, a quiet latch). Queued input is dropped at the helper on stop. |
| Single acting lock: one agent acts on the computer at a time | `src/freefall/safety/acting.py` | Electron single-instance lock + a single agent instance per renderer; the helper executes commands strictly sequentially over its one stdio pipe. |
| Modes: dry-run (default), guide (show only), background, drive | `protocol/freefall-protocol.v1.json` `x-modes` | `SkyMode = "guide" | "dry-run" | "background" | "drive"` (guide = dry-run + overlay highlight). Default `guide`. |
| Pluggable STT: local whisper server, cloud transcription, fake; language hint; never treat silence as "you said nothing" | `src/freefall/audio/stt.py` | `src/features/sky/stt.ts`: `web` (Web Speech, independent of chat voice input), `local` (loopback whisper HTTP), `cloud` (OpenAI-compatible transcription via user's provider). Explicit error states. |
| MCP server on loopback with bearer token, `observe`/`act` tools | `src/freefall/mcp/__init__.py` | `desktop/mcpServer.js`: loopback HTTP on `127.0.0.1:8917`, bearer token (`SKY_MCP_TOKEN`, ≥32 chars), `observe`/`act` tools. `/act` is kind-whitelisted at the edge; the renderer safety gate does NOT apply on this path (documented deviation in `SKYHARNESS_SECURITY.md`). Off by default. |
| Private mode: bind to one app instance, fail closed | `protocol/README.md` | `privateApp` setting: capture restricted to one window handle; foreign frame stops capture. |
| Secure fields never read/listed; another app's name never sent to brain | `protocol/README.md` | Helper UIA walk skips password fields; screenshots masked over password rects before sending; only target window title sent. |
| Windows input via SendInput with tagged extra-info to distinguish agent vs user input | `src/freefall/act/windows.py` | C# helper `SendInput` with `dwExtraInfo` tag; same idea. |
| Brain/client split over loopback WebSocket with JSON schema | `protocol/` | Electron main ⇄ renderer IPC (typed, validated) + main ⇄ helper stdio JSON-lines. No WebSocket needed; loopback HTTP server already exists for the web API. |
| Egress allowlist: caller cannot pick a provider that sends data off-machine unless user configured it | `src/freefall/safety/egress.py` | SkyHarness only uses providers/models the user added in OpenHarnex; STT cloud path requires explicit user config; first-send disclosure shown in UI. |

## 2. Deliberate deviations (and why)

1. **JSON actions instead of line grammar.** Freefall's line parser is
   lenient (bullets, code fences, smart quotes) because models write
   prose. SkyHarness requires one JSON object per step, validated with
   zod. Stricter = safer; the planner prompt demands JSON-only output
   and the parser extracts the first JSON object, rejecting everything
   else. Trade-off: slightly higher format-failure rate, mitigated by a
   repair retry (ask model to re-emit valid JSON once).
2. **Agent loop in the renderer, not a Python brain.** OpenHarnex keys
   are non-extractable `CryptoKey`s in the renderer. Running the loop
   there reuses `streamChat()` (all 4 formats, proxy, retry, usage) with
   zero duplication and zero key export. The main process never sees a
   key. Trade-off: renderer crash stops the agent (acceptable — the
   agent is UI-driven anyway).
3. **C# helper instead of Rust client.** .NET 8 single-file publish is
   simpler to build in CI (`dotnet publish`) and to sign (`signtool`)
   than the Rust workspace, and UIA + SendInput interop is first-class.
   Protocol is JSON-lines over stdio (same spirit as Freefall's wire
   contract, simpler transport).
4. **No bundled whisper binary in v1.** A whisper sidecar adds ~100 MB+.
   v1 supports loopback whisper servers (user-run) + Web Speech + cloud
   STT. Documented in `README-SKYHARNESS.md`.
5. **No decider model by default.** Freefall's fast decision model is
   optional in SkyHarness: the offline risky-word gate is the default;
   a second model can be picked as "safety decider" in settings.
6. **Overlay is a separate Electron window, not a client overlay.**
   Electron gives us always-on-top + focusless + capture-excluded
   (`WDA_EXCLUDEFROMCAPTURE`) for free. Guide-mode highlight is drawn
   by the helper/main process as a border window (v1: status text +
   last-action marker in the overlay; full-screen ink drawing is a
   follow-up).

## 3. OpenSkydive references (secondary)

- `Mars-CRM-Agent/OpenSkydive` (UIA background control, MCP,
  `observe`/`act` tools): the MCP tool shape (`observe` returns
  screenshot + UIA summary; `act` takes one schema-checked action)
  follows this pattern.
- `wr-web/openskydive` (local VLM, offline): SkyHarness supports
  loopback providers (Ollama/LM Studio/vLLM/llama.cpp) as first-class
  providers — they already exist in OpenHarnex as custom/OpenAI-format
  providers, so offline mode needs no new code path.

## 4. Attribution

Freefall is MIT-licensed. SkyHarness reimplements its concepts in
TypeScript/C# without copying source. This document records the
conceptual lineage. If any Freefall-derived snippet is ever copied
verbatim, the MIT license header and copyright notice must be added at
that location.
