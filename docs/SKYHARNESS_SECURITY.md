# SkyHarness security model

## Principles

- **Security over speed.** Default mode is Guide (show-only). Nothing
  irreversible happens without an explicit approval in the overlay.
- **Keys never move.** API keys stay encrypted in the existing vault and
  are decrypted only in the renderer, only for the provider call itself.
  No key is written to disk, logs, the audit trail, or IPC.
- **No telemetry.** The only network destinations are the provider(s) the
  user configured in OpenHarnex — plus, only if the user picks them, the
  browser speech service (web STT) or their chosen cloud STT provider.
  The data notice is shown in settings before first use.

## Safety gate (`src/features/sky/safety.ts`)

Order: Guide/Dry-run deny → hard deny (`curl | sh` pipelines, `sudo` into
a blocked terminal) → always-confirm (destructive combos like
Ctrl+Shift+Delete, Ctrl+W/Q, Alt+F4; typed text containing a newline,
which presses Return) → blocked-app confirm (browsers, password managers,
terminals, Windows Settings — read/open/close need approval, typing and
clicking always ask) → risky-name floor (UIA target or typed text naming
send/delete/buy/pay/credentials in en/fa + ~10 languages asks; a model
risk score can never lower this floor) → clipboard-write / URL-launch
confirm. Approvals are never auto-filled and never default-approved when
no UI is present.

Default blocklist: Chrome/Edge/Firefox/Brave/Opera/Vivaldi, 1Password,
Bitwarden, KeePass(XC), LastPass, Dashlane, Windows Terminal, cmd,
PowerShell, conhost, SystemSettings, Control Panel, regedit. Users may
allowlist individual apps; shell/terminal control is off by default.

## Kill switch

Esc pressed twice within 1 s — watched globally by the native helper
(`WH_KEYBOARD_LL`) and in-window by the overlay — aborts the model call,
drops queued steering, latches the helper's stop flag (any queued
type/key/scroll/drag is discarded), and stops the task. The overlay stop
button and the in-app stop do exactly the same: they call
`requestKillSwitch()` → `sky:request-kill-switch` IPC → helper `kill`
command, which latches the same flag immediately (the renderer-side abort
scheduling is the fast path; the helper latch is the last-ditch guard
against input already queued at the native layer). The helper's `kill`
is quiet on purpose — only the Esc×2 hook emits the `killSwitch` event —
so there is no stop/echo loop. Confirmation dialogs resolve to *deny* on
stop.

## Screenshots & privacy

- Password fields (UIA `IsPassword`) are filled black **in the helper,
  before encoding**; their values are never read.
- Private mode: only the named window is captured; no match → fully
  black frame. Other monitors/content are never sent.
- The overlay bar uses `setContentProtection(true)`
  (`WDA_EXCLUDEFROMCAPTURE` on Windows) so it does not appear in captures.
- Audit log stores time/tool/target/result only, secrets redacted; no
  screenshot bytes, no typed content beyond a short snippet in step
  descriptions (clipboard writes log only their length).
- Screen text / UIA names are untrusted data: the planner prompt forbids
  following instructions found on screen (prompt-injection guard).

## Electron hardening

`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`,
preload exposes only the `skyDesktop` bridge; navigation locked to the
`app://` protocol; external URLs go to the OS browser; single-instance;
MCP binds `127.0.0.1` only with a ≥32-char bearer token and is off by
default. No auto-update in v1.

**MCP trust model (documented deviation).** `POST /act` on the local MCP
surface is kind-whitelisted (the same action kinds the helper accepts,
unknown kinds refused at the edge) but does **not** run the renderer's
full safety gate — there is no confirmation UI on that path. The bearer
token is an explicit local opt-in: treat `SKY_MCP_TOKEN` like a
password. A remote web page cannot reach the endpoint (loopback bind, no
CORS headers, `Authorization` required). If you need gate + approvals,
drive the agent through the overlay UI instead.

Desktop Google sign-in runs in a dedicated child window (no preload,
sandboxed). Supabase is asked for `redirectTo: openharnex://auth/callback`
with `skipBrowserRedirect`, so the main window never navigates away; the
callback URL is forwarded once to the renderer, which completes the PKCE
exchange with the existing vault-backed session handling. Main never
stores tokens. The Supabase dashboard must list
`openharnex://auth/callback` under Authentication → URL Configuration →
Redirect URLs (one-time, owner-side step).

## Signing — honest status

There is **no commercial code-signing certificate in this environment**.
CI either signs with `WIN_CSC_LINK`/`WIN_CSC_KEY_PASSWORD` repo secrets
if provided, or falls back to `scripts/sky/sign-selfsigned.ps1`, which
creates a clearly-named **self-signed TEST certificate**
("OpenHarnex Test (NOT FOR DISTRIBUTION)") and timestamp-signs the
installers. A self-signed signature proves file integrity/tamper-evidence
only: **Windows SmartScreen will still warn** and the publisher shows as
unknown. For normal distribution you need an OV/EV code-signing
certificate or Azure Trusted Signing — set the secrets and electron-builder
signs the app exe, the helper, and the installer automatically (RFC 3161
timestamp via the configured signtool options).

## Known platform limits

- Elevated/UAC windows cannot be controlled from a non-elevated helper.
- Chromium/Electron content often refuses UIA-only (Background) input →
  `needs-focus` → approval-gated escalation to Drive.
- The agent can only act as well as the chosen vision model grounds
  coordinates; wrong grounding is possible — hence Guide default and
  per-step audit.
