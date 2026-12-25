# SkyHarnex — artifact inventory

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
| `SkyHarnex-Setup-1.0.0.exe` | 139,157,896 | in `SHA256SUMS.txt` (191 B) — verify locally |
| `SkyHarnex-Portable-1.0.0.exe` | 138,912,696 | in `SHA256SUMS.txt` — verify locally |
| `SHA256SUMS.txt` | 191 | — |

### v1.0.1 — 2026-12-21T16:25:53Z (same branch, renamed product)

| Asset | Size (bytes) | SHA-256 |
| --- | --- | --- |
| `SkyHarnex-Setup-1.0.1.exe` | 139,166,544 | in `SHA256SUMS.txt` (189 B) — verify locally |
| `SkyHarnex-Portable-1.0.1.exe` | 138,921,312 | in `SHA256SUMS.txt` — verify locally |
| `SHA256SUMS.txt` | 189 | — |

Notes:

- v1.0.0/v1.0.1 carry the defects listed in `SKYHARNEX_AUDIT_REPORT.md`
  (P0-1 overlay never renders in the packaged app, P0-2 in-app Stop does
  not stop the helper). **Treat them as superseded** by
  `SkyHarnex-Setup-1.0.0-sky.8.exe` (below); they remain online only as
  build history and were not taken down by this audit (owner decision).
- Product name standardized to **SkyHarnex**: the v1.0.0 EXE assets were
  renamed in place (2026-12-22) to the `SkyHarnex-*` stems. That
  release's `SHA256SUMS.txt` content still lists the file names as they
  were at build time (the hash values are unchanged and still verify).

## 2. Current build — `SkyHarnex-Setup-1.0.0-sky.8.exe` (+ portable)

Also published as GitHub Release assets (direct .exe download):
`https://github.com/tomasrakpos/OpenHarnex/releases/tag/v1.0.0-sky.8` (final build: run 51328796661, commit b604c85).

Produced by `.github/workflows/windows-build.yml` on `windows-latest`
from branch `arena/d1ea3966-openharnex` (remediated tree, Supabase-connected,
product name standardized to SkyHarnex). Workflow artifact
`SkyHarnex-Windows-19-c3f92e3db2d6128e98baf7a6aa2bb12d30cb1101` (id 17595005487, 285,450,952 B, run 51169110381, 30-day retention, downloadable from the
Actions run page) contains:

| File | SHA-256 |
| --- | --- |
| `SkyHarnex-Setup-1.0.0-sky.8.exe` | `3a3f5c03a93773438a04fe0533b4581a41040b6a3c10d6e8659d927f96496061` |
| `SkyHarnex-Portable-1.0.0-sky.8.exe` | `b7fb11b8b664f13142b35d5e283bfaf1b4777e9952162c0745d4a3827f74763c` |
| `SHA256SUMS.txt` | the two lines above (also emitted as run annotations) |

### Previous rounds (the pre-rename zips carry the temporary name of that era)

Run 51160640935 (commit 47abc93, v1.0.0-sky.7, soft glow feather +
click-through; artifact 278,119,984 B):

| Role | SHA-256 |
| --- | --- |
| Setup installer | `923167d3140773b23251e9d6bf1c671ee7432c09e3b1ff3cf65abe0dc4a55313` |
| Portable | `3d1077555b74c232c1a5eeae484d1ae4b0729215b6a6ebc22e7b550b26d24d50` |

Run 51066245425 (commit 6c3698d, v1.0.0-sky.5, sky UI fixes;
artifact 278,118,465 B):

| Role | SHA-256 |
| --- | --- |
| Setup installer | `2f4b52b7e34ce6dfcf83e2201ba89a20d753b729f2627309fc0a8d6cfb5c4200` |
| Portable | `ab35e761044e723b16aa1747d40c3a82b28a74342388d140f819a15dce7f89c5` |

Run 51058456694 (commit 4e4691f, v1.0.0-sky.4, first SkyHarnex-named
build; artifact 278,118,170 B):

| Role | SHA-256 |
| --- | --- |
| Setup installer | `62d1f89cc255ae8a358ca2264189877629bb52c9b7218e3cf5ec993af6a9d9f2` |
| Portable | `c08f8c0ce200081e6cc2cd4994cdd7124cf3bcd0aa27d151f4944c74b5aee824` |

Run 51055383112 (commit b4636c2, v1.0.0-sky.3, Supabase-enabled;
artifact 278,118,262 B):

| Role | SHA-256 |
| --- | --- |
| Setup installer | `681de6458fb3ca137afcf3af200206134434373d4f3fda3b9fddd8572b4b847d` |
| Portable | `80dc115cc4ed362b40107fbc43b6cc0bde1adecd7d186c7919f53e68594f3ef6` |

Run 51047870678 (commit 59c7596, v1.0.0-sky.2, BYOK-only;
artifact 278,117,838 B):

| Role | SHA-256 |
| --- | --- |
| Setup installer | `a10d2357276abdf541f1e3fdcc4e5fbe51742fa6fdbe38c142c5b5f45cc4879e` |
| Portable | `fc9e34f5aa575c83419a81236641725c952f5f98566b693732f7820bd816a6ea` |

An earlier run (51045960618, commit 288740c) produced a 278,117,874 B
artifact from the same source before the checksum-annotation step existed.

**No GitHub Release and no tag is created for this build** — the
repository is public and this project stays private; the workflow has no
tag trigger and `contents: read` only. Distribution is the workflow
artifact (and whatever private channel you copy it to).

## 3. What is inside the installer (by construction)

- Electron 33 shell (`desktop/main.js` + `preload.js`, contextIsolation
  on, sandbox on) serving the built web app (`dist/`, unchanged
  OpenHarnex UI + additive SkyHarnex overlay code) over `app://`.
- `SkyHelper.exe` (C# .NET 8, self-contained single-file) as an
  extraResource.
- No auto-updater, no bundled whisper, no telemetry. The only network
  destinations at runtime are the user's own model providers (+ optional
  speech services the user selects). See `SKYHARNEX_SECURITY.md`.

## 4. Provenance

| Build | Source tree | Produced by |
| --- | --- | --- |
| v1.0.0 | `arena/25b7c361-openharnex` @ f065060-era (CI run 50825904858, artifact 278,083,489 B) | `windows-build.yml`, self-signed test signature fallback |
| v1.0.1 | same branch, later commit | same |
| 1.0.0-sky.2 / sky.3 | `arena/d1ea3966-openharnex` @ 288740c…b4636c2 (pre-rename rounds) | same workflow, no release step |
| 1.0.0-sky.4 | `arena/d1ea3966-openharnex` @ 4e4691f | same workflow, no release step |
| 1.0.0-sky.5 | `arena/d1ea3966-openharnex` @ 6c3698d | same workflow, no release step |
| 1.0.0-sky.6 | `arena/d1ea3966-openharnex` @ bb3ad2d | same workflow, no release step |
| 1.0.0-sky.7 | `arena/d1ea3966-openharnex` @ 47abc93 | same workflow, no release step |
| 1.0.0-sky.8 | `arena/d1ea3966-openharnex` @ c3f92e3 (current) | same workflow, no release step |

Signing status (honest): **self-signed test certificate at best**
("OpenHarnex Test (NOT FOR DISTRIBUTION)"), SmartScreen will warn unless
`WIN_CSC_LINK`/`WIN_CSC_KEY_PASSWORD` repo secrets provide a real
OV/EV certificate. See `SKYHARNEX_SECURITY.md` §Signing.

## 5. Reviewer verification recipe (on your own machine)

```powershell
# PowerShell
Get-FileHash .\SkyHarnex-Setup-1.0.0-sky.8.exe -Algorithm SHA256
Get-Content .\SHA256SUMS.txt        # compare the two
# Optional static inspection:
#   & "C:\Program Files (x86)\Windows Kits\10\bin\*\x64\signtool.exe" verify /pa .\SkyHarnex-Setup-1.0.0-sky.8.exe
#   7z l .\SkyHarnex-Setup-1.0.0-sky.8.exe          # NSIS listing
#   clamscan .\SkyHarnex-Setup-1.0.0-sky.8.exe      # AV scan
```

```bash
# Linux/macOS
sha256sum -c SHA256SUMS.txt   # after renaming to match, or compare by hand
```
