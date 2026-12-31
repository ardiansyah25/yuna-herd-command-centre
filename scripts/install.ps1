param(
  [switch]$Force,
  [switch]$StartEngine
)
$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot
$appHome = Join-Path $env:USERPROFILE ".config\herdr-app"
$coreTemplates = Join-Path $env:APPDATA "herdr-core\templates"
$coreTemplatesUnix = Join-Path $env:USERPROFILE ".config\herdr-core\templates"
$yunaDir = Join-Path $env:USERPROFILE "yuna-workspace"

New-Item -ItemType Directory -Force -Path "$appHome\layouts", "$appHome\mods", "$appHome\orchestrator", "$appHome\data", $coreTemplates, $coreTemplatesUnix, $yunaDir | Out-Null

# Layout
Copy-Item "$repo\herdr-app\layouts\yuna-command-center.json" "$appHome\layouts\" -Force

# Mods
Get-ChildItem "$repo\herdr-app\mods" -Directory | ForEach-Object {
  Copy-Item $_.FullName "$appHome\mods\$($_.Name)" -Recurse -Force
}

# Headless engine & sync scripts
Copy-Item "$repo\herdr-app\orchestrator\*.mjs" "$appHome\orchestrator\" -Force

# Core templates (Windows AppData + ~/.config mirror)
Copy-Item "$repo\herdr-core\templates\role-*.md" "$coreTemplates\" -Force
Copy-Item "$repo\herdr-core\templates\role-*.md" "$coreTemplatesUnix\" -Force

# Yuna workspace
Copy-Item "$repo\yuna-workspace\AGENTS.md" "$yunaDir\" -Force
Copy-Item "$repo\yuna-workspace\GEMINI.md" "$yunaDir\" -Force

# Config files (only copy if missing or -Force)
if ($Force -or -not (Test-Path "$appHome\orchestration.json")) {
  Copy-Item "$repo\herdr-app\orchestration.example.json" "$appHome\orchestration.json" -Force
  Write-Host "orchestration.json dibuat dari example (sesuaikan folder project di Config)." -ForegroundColor Yellow
}
if ($Force -or -not (Test-Path "$appHome\issues.json")) {
  Copy-Item "$repo\herdr-app\issues.example.json" "$appHome\issues.json" -Force
  Write-Host "issues.json dibuat dari example (isi token jika pakai GitLab/GitHub Issues)." -ForegroundColor Yellow
}

if ($StartEngine) {
  hc run --bg --keep --outlive-parent --name orch-engine -- node "$appHome\orchestrator\engine.mjs" watch 5000
}

Write-Host "Install selesai! Switch ke layout: herdr-app do layout.switch --name yuna-command-center" -ForegroundColor Green
