param()
$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot
$appHome = Join-Path $env:USERPROFILE ".config\herdr-app"
$coreTemplates = Join-Path $env:APPDATA "herdr-core\templates"
$yunaDir = Join-Path $env:USERPROFILE "yuna-workspace"

$mods = @("acc-explorer","acc-board","acc-inbox","acc-kanban","acc-tasks","acc-issues","acc-files","acc-changes","acc-log","acc-tabs","orchestrator")

New-Item -ItemType Directory -Force -Path "$repo\herdr-app\layouts", "$repo\herdr-app\mods", "$repo\herdr-app\orchestrator", "$repo\herdr-core\templates", "$repo\yuna-workspace" | Out-Null

Copy-Item "$appHome\layouts\yuna-command-center.json" "$repo\herdr-app\layouts\" -Force

foreach ($m in $mods) {
  if (Test-Path "$appHome\mods\$m") {
    Remove-Item "$repo\herdr-app\mods\$m" -Recurse -Force -ErrorAction SilentlyContinue
    Copy-Item "$appHome\mods\$m" "$repo\herdr-app\mods\$m" -Recurse -Force
    Remove-Item "$repo\herdr-app\mods\$m\gpui-kit.d.ts" -ErrorAction SilentlyContinue
    Remove-Item "$repo\herdr-app\mods\$m\herdr.d.ts" -ErrorAction SilentlyContinue
    Remove-Item "$repo\herdr-app\mods\$m\jsconfig.json" -ErrorAction SilentlyContinue
  }
}

Copy-Item "$appHome\orchestrator\*.mjs" "$repo\herdr-app\orchestrator\" -Force
Copy-Item "$coreTemplates\role-*.md" "$repo\herdr-core\templates\" -Force
Copy-Item "$yunaDir\AGENTS.md" "$repo\yuna-workspace\" -Force
Copy-Item "$yunaDir\GEMINI.md" "$repo\yuna-workspace\" -Force

# Sanitized examples (never export tokens!)
if (Test-Path "$appHome\orchestration.json") {
  Copy-Item "$appHome\orchestration.json" "$repo\herdr-app\orchestration.example.json" -Force
}
if (Test-Path "$appHome\issues.json") {
  $issues = Get-Content "$appHome\issues.json" -Raw | ConvertFrom-Json
  foreach ($prop in $issues.projects.PSObject.Properties) {
    $prop.Value.token = ""
  }
  $issues | ConvertTo-Json -Depth 10 | Set-Content "$repo\herdr-app\issues.example.json" -Encoding UTF8
}

Write-Host "Export selesai ke: $repo" -ForegroundColor Green
