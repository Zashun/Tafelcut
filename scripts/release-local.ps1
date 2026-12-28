param(
    [Parameter(Mandatory = $true)]
    [string]$Version,

    [string]$Notes = "Installiere dieses Update direkt ueber die automatische Update-Benachrichtigung in Tafelcut.",

    [string]$KeyPath = "$env:USERPROFILE\.tauri\tafelcut.key",

    [string]$Repo = "Zashun/Tafelcut"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

if ($Version -notmatch '^\d+\.\d+\.\d+$') {
    throw "Ungueltige Version '$Version'. Erwartet: X.Y.Z (z.B. 0.9.3)"
}
if (-not (Test-Path $KeyPath)) {
    throw "Signatur-Key nicht gefunden: $KeyPath"
}
if (-not (Test-Path (Join-Path $Root "src-tauri\resources\bin\ffmpeg.exe"))) {
    throw "Lokales FFmpeg fehlt unter src-tauri\resources\bin\ffmpeg.exe"
}

$tag = "v$Version"
Write-Host "==> Starte lokalen Schnell-Release fuer Tafelcut $tag..." -ForegroundColor Cyan

# 1. Signatur-Key nur fuer diesen Prozess laden (wird nie geloggt oder committed)
$env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content -Raw -Path $KeyPath).Trim()
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""

# 2. Lokaler inkrementeller NSIS-Build inkl. Signatur (.exe + .exe.sig)
Write-Host "==> Baue signierten NSIS-Installer lokal..." -ForegroundColor Cyan
npx.cmd tauri build --bundles nsis
if ($LASTEXITCODE -ne 0) {
    throw "Lokaler Tauri-Build fehlgeschlagen (Exit-Code $LASTEXITCODE)"
}

$nsisDir = Join-Path $Root "src-tauri\target\release\bundle\nsis"
$installer = Join-Path $nsisDir "Tafelcut_${Version}_x64-setup.exe"
$sigFile = "${installer}.sig"

if (-not (Test-Path $installer)) {
    throw "Installer nicht gefunden: $installer"
}
if (-not (Test-Path $sigFile)) {
    throw "Signatur-Datei nicht gefunden: $sigFile (createUpdaterArtifacts aktiv?)"
}

# 3. latest.json fuer tauri-plugin-updater erzeugen
$signature = (Get-Content -Raw -Path $sigFile).Trim()
$pubDate = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
$downloadUrl = "https://github.com/$Repo/releases/download/$tag/Tafelcut_${Version}_x64-setup.exe"

$latestObj = [ordered]@{
    version   = $Version
    notes     = $Notes
    pub_date  = $pubDate
    platforms = [ordered]@{
        "windows-x86_64" = [ordered]@{
            signature = $signature
            url       = $downloadUrl
        }
    }
}

$latestJsonPath = Join-Path $nsisDir "latest.json"
$latestJsonContent = $latestObj | ConvertTo-Json -Depth 5
# UTF-8 WITHOUT BOM (PowerShell 5.1 Set-Content -Encoding UTF8 writes a BOM that breaks serde_json in tauri-plugin-updater!)
[System.IO.File]::WriteAllText($latestJsonPath, $latestJsonContent, [System.Text.UTF8Encoding]::new($false))

# 4. GitHub Release direkt hochladen (ohne 8-Minuten-Cloud-Build)
Write-Host "==> Veroeffentliche Release $tag auf GitHub ($Repo)..." -ForegroundColor Cyan
$prevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
gh release view $tag --repo $Repo *> $null
$releaseExists = ($LASTEXITCODE -eq 0)
$ErrorActionPreference = $prevEap

if ($releaseExists) {
    gh release upload $tag $installer $sigFile $latestJsonPath --repo $Repo --clobber
} else {
    gh release create $tag $installer $sigFile $latestJsonPath `
        --repo $Repo `
        --title "Tafelcut $tag" `
        --notes $Notes
}
if ($LASTEXITCODE -ne 0) {
    throw "GitHub Release Upload fehlgeschlagen (Exit-Code $LASTEXITCODE)"
}

# Key wieder aus der Umgebung entfernen
Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY -ErrorAction SilentlyContinue
Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue

Write-Host "==> Fertig! Tafelcut $tag ist sofort live fuer den Auto-Updater:" -ForegroundColor Green
Write-Host "    https://github.com/$Repo/releases/tag/$tag" -ForegroundColor Green
