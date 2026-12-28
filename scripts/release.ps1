param(
  [Parameter(Mandatory = $true)]
  [string]$Version,
  [string]$Notes = "Release v$Version"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if ($Version -notmatch '^\d+\.\d+\.\d+$') {
  throw "Bitte Version im Format X.Y.Z angeben (z. B. 0.8.1)."
}

Write-Host "Aktualisiere Version auf $Version ..." -ForegroundColor Cyan

# 1. package.json
$pkgPath = Join-Path $root "package.json"
(Get-Content $pkgPath -Raw) -replace '"version":\s*"[^"]+"', "`"version`": `"$Version`"" | Set-Content $pkgPath -NoNewline

# 2. src-tauri/Cargo.toml
$cargoPath = Join-Path $root "src-tauri\Cargo.toml"
(Get-Content $cargoPath -Raw) -replace '(?m)^version\s*=\s*"[^"]+"', "version = `"$Version`"" | Set-Content $cargoPath -NoNewline

# 3. src-tauri/tauri.conf.json
$confPath = Join-Path $root "src-tauri\tauri.conf.json"
$conf = Get-Content $confPath -Raw
$conf = $conf -replace '"version":\s*"[^"]+"', "`"version`": `"$Version`""
$conf = $conf -replace '"title":\s*"Tafelcut v[^ ]+', "`"title`": `"Tafelcut v$Version"
Set-Content $confPath $conf -NoNewline

# 4. src-tauri/src/media.rs
$mediaPath = Join-Path $root "src-tauri\src\media.rs"
(Get-Content $mediaPath -Raw) -replace 'version:\s*"[^"]+"\.to_string\(\)', "version: `"$Version`".to_string()" | Set-Content $mediaPath -NoNewline

# 5. src/components/TopBar.tsx
$topPath = Join-Path $root "src\components\TopBar.tsx"
(Get-Content $topPath -Raw) -replace 'font-mono">v[0-9.]+</span>', "font-mono`">v$Version</span>" | Set-Content $topPath -NoNewline

git add package.json src-tauri/Cargo.toml src-tauri/tauri.conf.json src-tauri/src/media.rs src/components/TopBar.tsx
git commit -m "chore: release v$Version - $Notes"
git tag -a "v$Version" -m "$Notes"
git push origin main
git push origin "v$Version"

Write-Host "Fertig! GitHub Actions baut jetzt automatisch den Installer & das Auto-Update unter:" -ForegroundColor Green
Write-Host "https://github.com/Zashun/Tafelcut/actions" -ForegroundColor Yellow
