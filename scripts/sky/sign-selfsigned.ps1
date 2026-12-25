# Signs built Windows artifacts with a self-created TEST certificate.
# This is NOT a commercial code-signing certificate: Windows SmartScreen
# will still warn, and the publisher will show as unknown. It only proves
# the file was produced by this build (tamper evidence), nothing more.
# For real distribution, buy an EV/OV code-signing certificate (or use
# Azure Trusted Signing) and set WIN_CSC_LINK / WIN_CSC_KEY_PASSWORD —
# electron-builder will then sign during `npm run dist` automatically.
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [switch]$Recurse
)

$ErrorActionPreference = "Stop"

$cert = Get-ChildItem Cert:\CurrentUser\My |
  Where-Object { $_.Subject -eq "CN=OpenHarnex Test (NOT FOR DISTRIBUTION)" } |
  Select-Object -First 1

if (-not $cert) {
  $cert = New-SelfSignedCertificate `
    -Type CodeSigningCert `
    -Subject "CN=OpenHarnex Test (NOT FOR DISTRIBUTION)" `
    -KeyUsage DigitalSignature `
    -FriendlyName "OpenHarnex Test" `
    -CertStoreLocation "Cert:\CurrentUser\My" `
    -NotAfter (Get-Date).AddYears(3)
  Write-Host "Created self-signed TEST certificate $($cert.Thumbprint)"
}

$signtool = Get-Command signtool.exe -ErrorAction SilentlyContinue
if (-not $signtool) {
  # Windows SDK path fallback (present on windows-latest runners).
  $candidate = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending | Select-Object -First 1
  if ($candidate) { $signtool = $candidate.FullName }
}
if (-not $signtool) {
  Write-Warning "signtool.exe not found; skipping signing."
  exit 0
}
if ($signtool -isnot [string]) { $signtool = $signtool.Source }

$files = if ($Recurse) {
  Get-ChildItem $Path -Recurse -Filter *.exe
} else {
  Get-ChildItem $Path -Filter *.exe
}

foreach ($f in $files) {
  Write-Host "Signing (self-signed TEST) $($f.FullName)"
  & $signtool sign /fd SHA256 /sha1 $cert.Thumbprint /tr http://timestamp.digicert.com /td SHA256 $f.FullName
  if ($LASTEXITCODE -ne 0) { throw "signtool failed for $($f.Name) ($LASTEXITCODE)" }
}
Write-Host "Done. NOTE: self-signed test signature only — SmartScreen will still warn."
