# SkyHarness — artifact inventory

Date: 2026-12-22 · Collected from the GitHub API (metadata) and CI run
output. **Read the evidence limits first** — they constrain what this
inventory can assert.

## Evidence limits (why some fields say "verify locally")

This audit sandbox cannot download binary blobs: `release-assets.githubusercontent.com`,
`*.blob.core.windows.net` (Azure storage behind GitHub artifacts and
release assets) and `results-receiver.actions.githubusercontent.com`
(job logs) all fail at the network level, and no local binary-inspection
tooling exists here (no `7z`, `clamscan`, `osslsigncode`, `binwalk`,
`wine`, `dotnet`). Therefore:

- SHA-256 values of published installers are **inside each release's
  `SHA256SUMS.txt` asset** — download it together with the EXE and
  compare (`sha256sum -c` / `Get-FileHash`). This file cannot be read
  from this sandbox; do not treat any hash as verified until you do this.
- The CI build prints `SHA256SUMS.txt` to the job log **and** emits each
  line as a run annotation (visible on the run page and readable via the
  Checks API), so the hashes are recoverable without blob access.
- Static inspection of the EXE contents (AV scan, NSIS listing, signature
  check) is **not performed here**; commands to run on the reviewer's
  machine are listed at the bottom.

## 1. Published releases (built from the audited tree)

Source: `GET /repos/tomasrakpos/OpenHarnex/releases` (2026-12-22).

### v1.0.0 — 2026-12-21T15:02:59Z (branch `arena/25b7c361-openharnex`)

| Asset | Size (bytes) | SHA-256 |
| --- | --- | --- |
| `SkyHarness-Setup-1.0.0.exe` | 139,157,896 | in `SHA256SUMS.txt` (191 B) — verify locally |
| `SkyHarness-Portable-1.0.0.exe` | 138,912,696 | in `SHA256SUMS.txt` — verify locally |
| `SHA256SUMS.txt` | 191 | — |

### v1.0.1 — 2026-12-21T16:25:53Z (same branch, renamed product)

| Asset | Size (bytes) | SHA-256 |
| --- | --- | --- |
| `SkyHarnex-Setup-1.0.1.exe` | 139,166,544 | in `SHA256SUMS.txt` (189 B) — verify locally |
| `SkyHarnex-Portable-1.0.1.exe` | 138,921,312 | in `SHA256SUMS.txt` — verify locally |
| `SHA256SUMS.txt` | 189 | — |

Notes:

- v1.0.0/v1.0.1 carry the defects listed in `SKYHARNESS_AUDIT_REPORT.md`
  (P0-1 overlay never renders in the packaged app, P0-2 in-app Stop does
  not stop the helper). **Treat them as superseded** by
  `SkyHarness-Setup-1.0.0-sky.2.exe` (below); they remain online only as
  build history and were not taken down by this audit (owner decision).
- The v1.0.1 assets use the drifted "SkyHarnex" name; v1.0.0 already used
  the required `SkyHarness-*` stems.

## 2. Current build — `SkyHarness-Setup-1.0.0-sky.2.exe` (+ portable)

Produced by `.github/workflows/windows-build.yml` on `windows-latest`
from branch `arena/d1ea3966-openharnex` (remediated tree).

**Definitive run 51047870678 (commit 59c7596) — success.** Workflow
artifact `SkyHarness-Windows-13-59c75968cdd35f47c83f1ec2bde40da5d44a2f5e`
(id 17542671601, 278,117,838 B, 30-day retention, downloadable from the
Actions run page) contains:

| File | SHA-256 |
| --- | --- |
| `SkyHarness-Setup-1.0.0-sky.2.exe` | `a10d2357276abdf541f1e3fdcc4e5fbe51742fa6fdbe38c142c5b5f45cc4879e` |
| `SkyHarness-Portable-1.0.0-sky.2.exe` | `fc9e34f5aa575c83419a81236641725c952f5f98566b693732f7820bd816a6ea` |
| `SHA256SUMS.txt` | the two lines above (also emitted as run annotations) |

Hashes recovered from the run's annotations via the Checks API (blob
downloads are impossible from the audit sandbox — see Evidence limits);
cross-check them against `SHA256SUMS.txt` after you download. An earlier
run (51045960618, commit 288740c) produced
`SkyHarness-Windows-12-288740c…` (278,117,874 B) from the same source
before the checksum-annotation step existed.

**No GitHub Release and no tag is created for this build** — the
repository is public and this project stays private; the workflow has no
tag trigger and `contents: read` only. Distribution is the workflow
artifact (and whatever private channel you copy it to).

## 3. What is inside the installer (by construction)

- Electron 33 shell (`desktop/main.js` + `preload.js`, contextIsolation
  on, sandbox on) serving the built web app (`dist/`, unchanged
  OpenHarnex UI + additive SkyHarness overlay code) over `app://`.
- `SkyHelper.exe` (C# .NET 8, self-contained single-file) as an
  extraResource.
- No auto-updater, no bundled whisper, no telemetry. The only network
  destinations at runtime are the user's own model providers (+ optional
  speech services the user selects). See `SKYHARNESS_SECURITY.md`.

## 4. Provenance

| Build | Source tree | Produced by |
| --- | --- | --- |
| v1.0.0 | `arena/25b7c361-openharnex` @ f065060-era (CI run 50825904858, artifact `SkyHarness-Windows-6-…`, 278,083,489 B) | `windows-build.yml`, self-signed test signature fallback |
| v1.0.1 | same branch, later commit | same |
| 1.0.0-sky.2 | `arena/d1ea3966-openharnex` @ 288740c+ (this branch) | same workflow, no release step |

Signing status (honest): **self-signed test certificate at best**
("OpenHarnex Test (NOT FOR DISTRIBUTION)"), SmartScreen will warn unless
`WIN_CSC_LINK`/`WIN_CSC_KEY_PASSWORD` repo secrets provide a real
OV/EV certificate. See `SKYHARNESS_SECURITY.md` §Signing.

## 5. Reviewer verification recipe (on your own machine)

```powershell
# PowerShell
Get-FileHash .\SkyHarness-Setup-1.0.0-sky.2.exe -Algorithm SHA256
Get-Content .\SHA256SUMS.txt        # compare the two
# Optional static inspection:
#   & "C:\Program Files (x86)\Windows Kits\10\bin\*\x64\signtool.exe" verify /pa .\SkyHarness-Setup-1.0.0-sky.2.exe
#   7z l .\SkyHarness-Setup-1.0.0-sky.2.exe          # NSIS listing
#   clamscan .\SkyHarness-Setup-1.0.0-sky.2.exe      # AV scan
```

```bash
# Linux/macOS
sha256sum -c SHA256SUMS.txt   # after renaming to match, or compare by hand
```
