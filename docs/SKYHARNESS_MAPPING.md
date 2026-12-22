# SkyHarness mapping — what was learned from Freefall, and what differs

Reference: [Freefall](https://github.com/walidboulanouar/freefall) (MIT,
Python brain + Rust clients). Concepts and engineering decisions were
studied and re-implemented in this codebase's own architecture; no
Freefall source code is copied. The phase-0 study notes live in
`docs/SKYHARNESS_ARCHITECTURE_MAPPING.md`.

| Freefall concept | SkyHarness implementation |
| --- | --- |
| Planner loop (stream lines → safety → executor) | Renderer agent loop (`agent.ts`): observe → one schema-validated JSON action → gate → act. JSON instead of a line grammar because OpenHarnex providers return text reliably parseable to JSON, and validation is stronger. |
| Safety gate tiers (deny → confirm → decider risk → risky-name floor → fast path) | Same ordering in `safety.ts`, plus Windows-specific rules (destructive key combos, newline-typing, blocked apps). English/Farsi (+ ~10 languages) risky-word lists conceptually follow Freefall's multilingual approach, rewritten here. |
| Change-only frame gate + heartbeat | `ChangeGate` thumbnail diff (96×60) with heartbeat, wired into the agent loop: no planner call (and no image tokens) while the screen is static; helper downscales JPEGs to ≤1600 px. |
| Double-Esc kill switch | Native `WH_KEYBOARD_LL` hook in SkyHelper + in-overlay listener; stops agent, blacklists helper input, resolves confirmations as deny. |
| Single-actor lock | One agent instance/store flag; helper executes sequentially by construction. |
| Egress allowlist | Stronger here: keys never leave the renderer; the only egress is the user's already-configured providers (`providerBridge.ts` reuses `streamChat`). |
| SendInput with extra-info tagging | `SendInput` in C# helper; absolute/virtual-desk coords for multi-monitor, unicode typing. |
| Modes (dry-run/background/drive/guide) | Same four modes; Guide is the default. Background = UIA Invoke/Select/Toggle with `needs-focus` escalation; Drive = SendInput. |
| STT pluggable (local Whisper / cloud) | `web` (Web Speech, independent of chat voice input), `local` (loopback Whisper-compatible server), `cloud` (user's provider). No whisper binary is bundled in v1 (size/licensing) — documented deviation. |
| MCP with bearer token on loopback | `desktop/mcpServer.js` on `127.0.0.1:8917`, token-gated, off by default. Minimal JSON `/observe` + `/act` surface instead of full streamable-HTTP MCP — documented deviation, feature-flagged. |
| Brain/client split (WS on 127.0.0.1) | Electron main ↔ helper over stdio JSON-lines; renderer ↔ main over a context-isolated preload bridge. No listening socket for the core loop (smaller attack surface). |
| Rust Windows client | C#/.NET 8 helper instead: UIA types (`System.Windows.Automation`) and WinForms/Drawing are first-class there, and `dotnet publish` yields a signable single-file exe. Freefall's Rust approach would need extra UIA bindings. |

## Deliberate deviations (summary)

1. **Agent in renderer, not a separate brain service** — the vault keys
   only exist there; this keeps the existing engine untouched and keys
   out of IPC.
2. **JSON actions, not a line grammar** — schema-validated with zod;
   free-text model output is never executed.
3. **C# helper, not Rust** — UIA/SendInput/DPI ergonomics + one-file publish.
4. **No bundled Whisper in v1** — local server mode for users who run one;
   web/cloud paths covered. Bundling is a size/download decision, flagged.
5. **MCP is a minimal loopback surface**, feature-flagged off by default.
6. **No auto-update** — deliberate attack-surface reduction for v1.

Attribution: Freefall is MIT-licensed (Copyright the Freefall authors).
SkyHarness re-implements the concepts above in original TypeScript/C#
code; any future direct code reuse must carry the MIT notice.
