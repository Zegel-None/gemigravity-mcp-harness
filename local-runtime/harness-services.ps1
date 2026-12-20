<#
.SYNOPSIS
  Detached Windows background service manager for Gemigravity MCP Harness.
  Manages 4 local background daemons (bridge :17755, slot1 :17881, edge :3006, dashboard :3000)
  outside any IDE/Agent terminal so they never block chat turns or die on session close.
.EXAMPLE
  pwsh -NoProfile -File D:\Agent-Studio\_harness\harness-services.ps1 start
  pwsh -NoProfile -File D:\Agent-Studio\_harness\harness-services.ps1 status
  pwsh -NoProfile -File D:\Agent-Studio\_harness\harness-services.ps1 stop
#>
param(
  [ValidateSet('start', 'stop', 'restart', 'status')]
  [string]$Action = 'status',
  [string[]]$Services = @('bridge17755', 'slot1-17881', 'edge-3006', 'dashboard-3000')
)

$ErrorActionPreference = 'Stop'
$HarnessRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$LogDir = Join-Path $HarnessRoot 'logs'
$PidFile = Join-Path $HarnessRoot 'services.pid.json'
if (-not (Test-Path $LogDir)) {
  New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
}

$RepoRoot = 'D:\Agent-Studio\gemigravity-mcp-harness'
$NodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $NodeExe) { $NodeExe = 'C:\Program Files\nodejs\node.exe' }
$PwshExe = (Get-Command pwsh -ErrorAction SilentlyContinue).Source
if (-not $PwshExe) { $PwshExe = 'powershell.exe' }

$ServiceDefs = [ordered]@{
  'bridge17755' = @{
    Port = 17755
    HealthUrl = 'http://127.0.0.1:17755/atp/health'
    FilePath = $PwshExe
    ArgumentList = @('-NoProfile', '-WindowStyle', 'Hidden', '-File', (Join-Path $HarnessRoot 'start-bridge17755.ps1'))
    WorkingDirectory = $HarnessRoot
  }
  'slot1-17881' = @{
    Port = 17881
    HealthUrl = 'http://127.0.0.1:17881/healthz'
    FilePath = $PwshExe
    ArgumentList = @('-NoProfile', '-WindowStyle', 'Hidden', '-File', (Join-Path $HarnessRoot 'start-slot1.ps1'))
    WorkingDirectory = $HarnessRoot
  }
  'edge-3006' = @{
    Port = 3006
    HealthUrl = 'http://127.0.0.1:3006/healthz'
    FilePath = $PwshExe
    ArgumentList = @('-NoProfile', '-WindowStyle', 'Hidden', '-File', (Join-Path $HarnessRoot 'start-edge3006.ps1'))
    WorkingDirectory = $HarnessRoot
  }
  'dashboard-3000' = @{
    Port = 3000
    HealthUrl = 'http://127.0.0.1:3000/'
    FilePath = $NodeExe
    ArgumentList = @((Join-Path $RepoRoot 'node_modules\vite\bin\vite.js'), '--port', '3000', '--host', '127.0.0.1')
    WorkingDirectory = $RepoRoot
  }
}

function Read-PidMap {
  if (Test-Path $PidFile) {
    try {
      $raw = Get-Content -Path $PidFile -Raw -Encoding UTF8 | ConvertFrom-Json
      $map = @{}
      foreach ($p in $raw.PSObject.Properties) { $map[$p.Name] = [int]$p.Value }
      return $map
    } catch {}
  }
  return @{}
}

function Save-PidMap($map) {
  $json = ($map | ConvertTo-Json -Depth 3)
  [System.IO.File]::WriteAllText($PidFile, $json, [System.Text.UTF8Encoding]::new($false))
}

function Test-Health($url) {
  try {
    $r = Invoke-WebRequest -Uri $url -TimeoutSec 2 -UseBasicParsing -ErrorAction Stop
    return ($r.StatusCode -ge 200 -and $r.StatusCode -lt 300)
  } catch {
    return $false
  }
}

function Get-ListeningPid($port) {
  try {
    $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($conn) { return [int]$conn.OwningProcess }
  } catch {}
  return $null
}

function Stop-OneService($name, $pidMap) {
  $def = $ServiceDefs[$name]
  $pidsToKill = New-Object System.Collections.Generic.HashSet[int]
  if ($pidMap.ContainsKey($name) -and $pidMap[$name] -gt 0) {
    [void]$pidsToKill.Add([int]$pidMap[$name])
  }
  $listenPid = Get-ListeningPid $def.Port
  if ($listenPid) { [void]$pidsToKill.Add([int]$listenPid) }

  foreach ($procId in $pidsToKill) {
    if (Get-Process -Id $procId -ErrorAction SilentlyContinue) {
      & taskkill.exe /PID $procId /T /F 2>$null | Out-Null
    }
  }
  $pidMap.Remove($name) | Out-Null
}

function Start-OneService($name, $pidMap) {
  $def = $ServiceDefs[$name]
  if (Test-Health $def.HealthUrl) {
    $lp = Get-ListeningPid $def.Port
    if ($lp) { $pidMap[$name] = $lp }
    return
  }
  $outLog = Join-Path $LogDir "$name.log"
  $quotedArgs = ($def.ArgumentList | ForEach-Object {
    if ($_ -match '\s') { '"' + $_ + '"' } else { $_ }
  }) -join ' '
  $cmdLine = "cmd.exe /d /s /c `"`"$($def.FilePath)`" $quotedArgs >> `"$outLog`" 2>&1`""
  $startup = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ ShowWindow = [uint16]0 } -ClientOnly
  $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = $cmdLine
    CurrentDirectory = $def.WorkingDirectory
    ProcessStartupInformation = $startup
  }
  if ($res.ReturnValue -ne 0) {
    throw "Failed to spawn detached service '$name' (Win32_Process.Create rc=$($res.ReturnValue))"
  }
  $pidMap[$name] = [int]$res.ProcessId
}

$pidMap = Read-PidMap
$targets = $Services | Where-Object { $ServiceDefs.Contains($_) }

if ($Action -eq 'stop' -or $Action -eq 'restart') {
  foreach ($s in $targets) { Stop-OneService $s $pidMap }
  Save-PidMap $pidMap
  if ($Action -eq 'restart') { Start-Sleep -Milliseconds 600 }
}

if ($Action -eq 'start' -or $Action -eq 'restart') {
  foreach ($s in $targets) { Start-OneService $s $pidMap }
  Save-PidMap $pidMap
  # Wait briefly for HTTP readiness (up to 8s)
  for ($i = 0; $i -lt 16; $i++) {
    $allUp = $true
    foreach ($s in $targets) {
      if (-not (Test-Health $ServiceDefs[$s].HealthUrl)) { $allUp = $false; break }
    }
    if ($allUp) { break }
    Start-Sleep -Milliseconds 500
  }
}

$rows = foreach ($s in $targets) {
  $def = $ServiceDefs[$s]
  $healthy = Test-Health $def.HealthUrl
  $listenPid = Get-ListeningPid $def.Port
  if ($listenPid) { $pidMap[$s] = $listenPid }
  [PSCustomObject]@{
    Service = $s
    Port = $def.Port
    Healthy = $healthy
    Pid = $listenPid
    HealthUrl = $def.HealthUrl
  }
}
Save-PidMap $pidMap
$rows | Format-Table -AutoSize
