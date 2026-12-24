param(
  [string]$ExtensionDir = "",
  [ValidateSet("antigravity", "dsh", "all")]
  [string]$Target = "antigravity",
  [switch]$InstallDeps,
  [switch]$InstallSkills,
  [switch]$PatchExtension,
  [switch]$RunTests
)

$ErrorActionPreference = 'Stop'
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $utf8NoBom
$OutputEncoding = $utf8NoBom

$SupervisorRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$MonorepoRoot = (Resolve-Path (Join-Path $SupervisorRoot '..')).Path
$SupervisorSlash = $SupervisorRoot.Replace('\', '/')
$HomeDir = if (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE)) { $env:USERPROFILE } else { $HOME }
$GeminiConfigDir = Join-Path $HomeDir '.gemini\config'
$AntigravitySkillsRoot = Join-Path $GeminiConfigDir 'skills'
$DshSkillsRoot = Join-Path $HomeDir '.dsh\skills'

$HasPyLauncher = $null -ne (Get-Command py -ErrorAction SilentlyContinue)
function Invoke-Py314([string[]]$PyArgs) {
  if ($HasPyLauncher) {
    Invoke-Checked 'py' (@('-3.14') + $PyArgs)
  } else {
    Invoke-Checked 'python' $PyArgs
  }
}

function Invoke-Checked([string]$Exe, [string[]]$ArgList) {
  & $Exe @ArgList
  if ($LASTEXITCODE -ne 0) {
    throw "Command failed with exit code ${LASTEXITCODE}: $Exe $($ArgList -join ' ')"
  }
}

if (-not ($InstallDeps -or $InstallSkills -or $PatchExtension -or $RunTests)) {
  $InstallDeps = $true
  $InstallSkills = $true
  $RunTests = $true
  if (-not [string]::IsNullOrWhiteSpace($ExtensionDir)) { $PatchExtension = $true }
}

Write-Host "=== Gemigravity Harness & Web Supervisor Installer ===" -ForegroundColor Cyan
Write-Host "Monorepo:   $MonorepoRoot"
Write-Host "Supervisor: $SupervisorRoot"
Write-Host "Target:     $Target"

if ($InstallDeps) {
  Write-Host "`n[1/4] Installing Python dependencies (requirements.txt) via Python 3.14..." -ForegroundColor Yellow
  Invoke-Py314 @('-m', 'pip', 'install', '-r', (Join-Path $SupervisorRoot 'requirements.txt'))
}

function Install-SkillFile([string]$skillName, [string]$destRoot) {
  $src = Join-Path $SupervisorRoot "skills\$skillName\SKILL.md"
  $dstDir = Join-Path $destRoot $skillName
  New-Item -ItemType Directory -Force -Path $dstDir | Out-Null
  $content = Get-Content $src -Raw -Encoding UTF8
  $content = $content.Replace('<REPO_ROOT>', $SupervisorRoot).Replace('<path-to-antigravity-web-supervisor>', $SupervisorRoot).Replace("`r`n", "`n")
  [System.IO.File]::WriteAllText((Join-Path $dstDir 'SKILL.md'), $content, $utf8NoBom)
  Write-Host "  Installed skill: $skillName -> $dstDir" -ForegroundColor Green
}

if ($InstallSkills) {
  if ($Target -in @('antigravity', 'all')) {
    Write-Host "`n[2/4] Syncing monorepo & supervisor skills to $AntigravitySkillsRoot..." -ForegroundColor Yellow
    Invoke-Py314 @((Join-Path $MonorepoRoot 'scripts\verify_harness_sync.py'), '--sync-skills')
    Install-SkillFile 'web-orch' $AntigravitySkillsRoot
  }
  if ($Target -in @('dsh', 'all')) {
    Write-Host "`n[2/4] Installing unified DSH Skill to $DshSkillsRoot..." -ForegroundColor Yellow
    Install-SkillFile 'web-supervisor' $DshSkillsRoot
  }
}

if ($PatchExtension) {
  if ([string]::IsNullOrWhiteSpace($ExtensionDir)) {
    throw 'Pass -ExtensionDir "<path-to-unpacked-MCP-SuperAssistant-G>" when using -PatchExtension.'
  }
  Write-Host "`n[3/4] Patching MCP-SuperAssistant-G at $ExtensionDir..." -ForegroundColor Yellow
  Invoke-Checked 'node' @((Join-Path $SupervisorRoot 'extension\patch_extension.mjs'), '--ext-dir', $ExtensionDir)
}

if ($RunTests) {
  Write-Host "`n[4/4] Running automated Python 3.14 & Node test gates..." -ForegroundColor Yellow
  Invoke-Py314 @((Join-Path $MonorepoRoot 'scripts\verify_harness_sync.py'))
  Invoke-Py314 @('-m', 'pytest', (Join-Path $SupervisorRoot 'tests'), '-q')
  Invoke-Checked 'node' @((Join-Path $SupervisorRoot 'tests\test_extension_net_tap.mjs'))
  if (-not [string]::IsNullOrWhiteSpace($ExtensionDir)) {
    Invoke-Checked 'node' @((Join-Path $SupervisorRoot 'tests\test_supervisor_bridge.mjs'), '--ext-dir', $ExtensionDir)
  } else {
    Write-Host "  Skipped extension VM bridge test (pass -ExtensionDir to include external bundle path)." -ForegroundColor DarkGray
  }
}

Write-Host "`n=== Next: Single-Source Configuration ===" -ForegroundColor Cyan
Write-Host "1) Point MCP hosts to: $SupervisorSlash/mcp/supervisor_mcp.py" -ForegroundColor White
Write-Host "2) Switch modes anytime with ZERO restarts:" -ForegroundColor White
Write-Host "   web_intervene(action='set_mode', mode='direct'|'host', director_tab_id=..., worker_tab_id=..., handoff_path=...)"
Write-Host "`nDone." -ForegroundColor Green
