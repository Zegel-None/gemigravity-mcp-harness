<#
.SYNOPSIS
  Detached Windows background service manager for Gemigravity MCP Harness.
  Manages 6 local background daemons (bridge :17755, slot1 :17881, edge :3006, streamable :3008, dashboard :3000, watch-minimize)
  outside any IDE/Agent terminal so they never block chat turns or die on session close.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\harness-services.ps1 start
  powershell -ExecutionPolicy Bypass -File D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\harness-services.ps1 status
  powershell -ExecutionPolicy Bypass -File D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\harness-services.ps1 stop
#>
param(
  [ValidateSet('start', 'stop', 'restart', 'status', 'self-test')]
  [string]$Action = 'status',
  [string[]]$Services = @('bridge17755', 'slot1-17881', 'edge-3006', 'streamable-3008', 'dashboard-3000', 'watch-minimize')
)

$ErrorActionPreference = 'Stop'

# Ensure System.Net.Http is loaded on Windows PowerShell 5.1 (.NET Framework 4.x)
try {
  Add-Type -AssemblyName System.Net.Http -ErrorAction SilentlyContinue
} catch {}

$HarnessRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $HarnessRoot
$RuntimeDir = Join-Path $RepoRoot '.runtime'
$LogDir = Join-Path $RuntimeDir 'logs'
$PidFile = Join-Path $RuntimeDir 'services.pid.json'
if (-not (Test-Path $LogDir)) {
  New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
}
$NodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $NodeExe) { $NodeExe = 'C:\Program Files\nodejs\node.exe' }
$PwshExe = (Get-Command pwsh -ErrorAction SilentlyContinue).Source
if (-not $PwshExe) { $PwshExe = 'powershell.exe' }
$PythonExe = (Get-Command python -ErrorAction SilentlyContinue).Source
if (-not $PythonExe -and (Test-Path 'C:\Python315\python.exe')) { $PythonExe = 'C:\Python315\python.exe' }
if (-not $PythonExe) { $PythonExe = 'python.exe' }
$StealthStateFile = Join-Path $RuntimeDir 'data\stealth-state.json'

$ServiceDefs = [ordered]@{
  'bridge17755' = @{
    Port = 17755
    HealthUrl = 'http://127.0.0.1:17755/atp/health'
    FallbackHealthUrl = 'http://127.0.0.1:17755/supervisor/health'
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
  'streamable-3008' = @{
    Port = 3008
    HealthUrl = 'http://127.0.0.1:3008/healthz'
    FilePath = $NodeExe
    ArgumentList = @((Join-Path $HarnessRoot 'streamable-mcp-hub.mjs'), '--port', '3008', '--host', '127.0.0.1')
    WorkingDirectory = $HarnessRoot
  }
  'dashboard-3000' = @{
    Port = 3000
    HealthUrl = 'http://127.0.0.1:3000/'
    FilePath = $NodeExe
    ArgumentList = @((Join-Path $RepoRoot 'node_modules\vite\bin\vite.js'), '--port', '3000', '--host', '127.0.0.1')
    WorkingDirectory = $RepoRoot
  }
  'watch-minimize' = @{
    Port = 0
    HealthUrl = $null
    ProcessMatch = 'toggle-stealth-worker\.py.*watch-minimize'
    FilePath = $PythonExe
    ArgumentList = @(
      (Join-Path $HarnessRoot 'stealth\toggle-stealth-worker.py'),
      'watch-minimize',
      '--keyword',
      'Google Gemini,Google AI Studio',
      '--state-file',
      $StealthStateFile
    )
    WorkingDirectory = $HarnessRoot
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

function Test-LoopbackUrl([string]$url) {
  if (-not $url) { return $false }
  # Path 1: HttpWebRequest with explicit $req.Proxy = $null (works natively in both PS 5.1 & PS 7, 100% bypasses Clash 127.0.0.1:7897)
  try {
    $req = [System.Net.WebRequest]::Create($url)
    $req.Method = 'GET'
    $req.Proxy = $null
    $req.Timeout = 2000
    if ($req -is [System.Net.HttpWebRequest]) {
      $req.ReadWriteTimeout = 2000
      $req.KeepAlive = $false
    }
    $resp = $req.GetResponse()
    try {
      $code = [int]$resp.StatusCode
      return ($code -ge 200 -and $code -lt 300)
    } finally {
      $resp.Close()
      $resp.Dispose()
    }
  } catch [System.Net.WebException] {
    if ($_.Exception.Response) {
      try { $_.Exception.Response.Close() } catch {}
    }
  } catch {}

  # Path 2: HttpClient fallback (System.Net.Http explicitly loaded above)
  try {
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.UseProxy = $false
    $client = New-Object System.Net.Http.HttpClient($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(2)
    try {
      $resp2 = $client.GetAsync($url).GetAwaiter().GetResult()
      return ([int]$resp2.StatusCode -ge 200 -and [int]$resp2.StatusCode -lt 300)
    } finally {
      $client.Dispose()
      $handler.Dispose()
    }
  } catch {
    return $false
  }
}

function Get-MatchingProcessPid([string]$pattern) {
  if (-not $pattern) { return $null }
  try {
    $proc = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object {
        $_.Name -match 'python' -and $_.CommandLine -and ($_.CommandLine -match $pattern)
      } | Select-Object -First 1
    if ($proc) { return [int]$proc.ProcessId }
  } catch {}
  return $null
}

function Test-ServiceHealth($def) {
  if ($def.ContainsKey('ProcessMatch') -and $def.ProcessMatch) {
    return ($null -ne (Get-MatchingProcessPid $def.ProcessMatch))
  }
  if (Test-LoopbackUrl $def.HealthUrl) { return $true }
  if ($def.ContainsKey('FallbackHealthUrl') -and $def.FallbackHealthUrl) {
    return (Test-LoopbackUrl $def.FallbackHealthUrl)
  }
  return $false
}

function Get-ListeningPid($port) {
  if (-not $port -or [int]$port -le 0) { return $null }
  try {
    $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($conn) { return [int]$conn.OwningProcess }
  } catch {}
  return $null
}

function Get-ServicePid($def) {
  if ($def.ContainsKey('ProcessMatch') -and $def.ProcessMatch) {
    return (Get-MatchingProcessPid $def.ProcessMatch)
  }
  return (Get-ListeningPid $def.Port)
}

function Get-AncestorPidSet([int]$startPid = $PID) {
  $ancestors = New-Object System.Collections.Generic.HashSet[int]
  [void]$ancestors.Add($startPid)
  try {
    $parentByPid = @{}
    foreach ($p in (Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)) {
      $parentByPid[[int]$p.ProcessId] = [int]$p.ParentProcessId
    }
    $cur = $startPid
    for ($hop = 0; $hop -lt 64; $hop++) {
      if (-not $parentByPid.ContainsKey($cur)) { break }
      $par = $parentByPid[$cur]
      if ($par -le 0 -or $ancestors.Contains($par)) { break }
      [void]$ancestors.Add($par)
      $cur = $par
    }
  } catch {}
  return $ancestors
}

function Find-SelfKillConflict($targetNames, $pidMap, [int]$callerPid = $PID) {
  $ancestors = Get-AncestorPidSet $callerPid
  foreach ($name in $targetNames) {
    $def = $ServiceDefs[$name]
    $candidatePids = New-Object System.Collections.Generic.HashSet[int]
    if ($pidMap.ContainsKey($name) -and [int]$pidMap[$name] -gt 0) {
      [void]$candidatePids.Add([int]$pidMap[$name])
    }
    $livePid = Get-ServicePid $def
    if ($livePid) { [void]$candidatePids.Add([int]$livePid) }
    foreach ($cp in $candidatePids) {
      if ($ancestors.Contains($cp)) {
        return [PSCustomObject]@{ Service = $name; TargetPid = $cp; CallerPid = $callerPid }
      }
    }
  }
  return $null
}

function Stop-OneService($name, $pidMap) {
  $def = $ServiceDefs[$name]
  $pidsToKill = New-Object System.Collections.Generic.HashSet[int]
  if ($pidMap.ContainsKey($name) -and $pidMap[$name] -gt 0) {
    [void]$pidsToKill.Add([int]$pidMap[$name])
  }
  $listenPid = Get-ServicePid $def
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
  if (Test-ServiceHealth $def) {
    $lp = Get-ServicePid $def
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

if ($Action -eq 'self-test') {
  $anc = Get-AncestorPidSet $PID
  if (-not $anc.Contains($PID)) {
    [Console]::Error.WriteLine("SELF_TEST_FAIL: current PID $PID missing from ancestor set")
    exit 1
  }
  $parentId = (Get-CimInstance Win32_Process -Filter "ProcessId = $PID" -ErrorAction SilentlyContinue).ParentProcessId
  if ($parentId -and [int]$parentId -gt 0 -and (-not $anc.Contains([int]$parentId))) {
    [Console]::Error.WriteLine("SELF_TEST_FAIL: parent PID $parentId missing from ancestor set")
    exit 1
  }
  $fakeMap = @{ 'edge-3006' = [int]$parentId }
  $conflict = Find-SelfKillConflict @('edge-3006') $fakeMap $PID
  if (-not $conflict -or $conflict.Service -ne 'edge-3006') {
    [Console]::Error.WriteLine("SELF_TEST_FAIL: failed to detect self-kill conflict against parent PID $parentId")
    exit 1
  }
  $safeMap = @{ 'edge-3006' = 999999 }
  $ancOnlySelf = $anc.Contains(999999)
  if ($ancOnlySelf) {
    [Console]::Error.WriteLine("SELF_TEST_FAIL: false positive on nonexistent PID 999999")
    exit 1
  }
  Write-Output "SELF_TEST_OK caller=$PID parent=$parentId ancestors=$($anc.Count) detected=$($conflict.Service):$($conflict.TargetPid)"
  exit 0
}

$pidMap = Read-PidMap
# Split comma-delimited strings (e.g. pwsh -File harness-services.ps1 restart -Services edge-3006,streamable-3008)
$expandedServices = foreach ($svc in $Services) {
  foreach ($part in ([string]$svc -split ',')) {
    $trimmed = $part.Trim()
    if ($trimmed) { $trimmed }
  }
}
# Accept legacy alias 'streamable-hub-3008' transparently and map to canonical 'streamable-3008'
$normalizedServices = foreach ($svc in $expandedServices) {
  if ($svc -eq 'streamable-hub-3008') { 'streamable-3008' } else { $svc }
}
$unknownServices = @($normalizedServices | Select-Object -Unique | Where-Object { -not $ServiceDefs.Contains($_) })
if ($unknownServices.Count -gt 0) {
  [Console]::Error.WriteLine("ERROR: Unknown service name(s): $($unknownServices -join ', '). Valid services: $($ServiceDefs.Keys -join ', ')")
  exit 1
}
$targets = @($normalizedServices | Select-Object -Unique | Where-Object { $ServiceDefs.Contains($_) })
if ($targets.Count -eq 0) {
  [Console]::Error.WriteLine("ERROR: No target services specified. Valid services: $($ServiceDefs.Keys -join ', ')")
  exit 1
}

if ($Action -eq 'stop' -or $Action -eq 'restart') {
  $selfKill = Find-SelfKillConflict $targets $pidMap $PID
  if ($selfKill) {
    [Console]::Error.WriteLine(
      "REFUSED_SELF_KILL: Caller (PID=$($selfKill.CallerPid)) is running inside target service '$($selfKill.Service)' (PID=$($selfKill.TargetPid)) process tree. " +
      "Stopping/restarting it from inside would kill this script mid-flight and sever the active MCP SSE session. " +
      "Do NOT retry from ctx_execute; emit [[SUPERVISOR_BLOCKED: need local host to restart $($selfKill.Service)]] so the local host/user restarts it externally when idle."
    )
    exit 2
  }
  foreach ($s in $targets) { Stop-OneService $s $pidMap }
  Save-PidMap $pidMap
  if ($Action -eq 'restart') { Start-Sleep -Milliseconds 600 }
}

if ($Action -eq 'start' -or $Action -eq 'restart') {
  $fixWinNatScript = Join-Path $HarnessRoot 'fix-winnat-ports.ps1'
  if (Test-Path $fixWinNatScript) {
    $excludedLines = & netsh.exe interface ipv4 show excludedportrange protocol=tcp 2>$null
    $blockedPorts = @()
    foreach ($s in $targets) {
      $p = [int]$ServiceDefs[$s].Port
      if ($p -le 0) { continue }
      foreach ($line in $excludedLines) {
        if ($line -match '^\s*(\d+)\s+(\d+)') {
          if ($p -ge [int]$Matches[1] -and $p -le [int]$Matches[2]) {
            $blockedPorts += "$s(:$p in $($Matches[1])-$($Matches[2]))"
            break
          }
        }
      }
    }
    if ($blockedPorts.Count -gt 0) {
      $isAdmin = $false
      try {
        $id = [Security.Principal.WindowsIdentity]::GetCurrent()
        $isAdmin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
      } catch {}
      if ($isAdmin) {
        Write-Warning ("WinNAT port exclusion detected ({0}); running fix-winnat-ports.ps1 automatically..." -f ($blockedPorts -join ', '))
        & $PwshExe -NoProfile -ExecutionPolicy Bypass -File $fixWinNatScript -Ensure | Out-Host
      } else {
        Write-Warning ("WinNAT port exclusion blocks {0}. Run fix-winnat-ports.ps1 -Ensure -Elevate (or the desktop Fix-WinNAT-Ports shortcut) as Administrator to fix permanently." -f ($blockedPorts -join ', '))
      }
    }
  }
  foreach ($s in $targets) { Start-OneService $s $pidMap }
  Save-PidMap $pidMap
  # Wait briefly for HTTP readiness (up to 8s)
  for ($i = 0; $i -lt 16; $i++) {
    $allUp = $true
    foreach ($s in $targets) {
      if (-not (Test-ServiceHealth $ServiceDefs[$s])) { $allUp = $false; break }
    }
    if ($allUp) { break }
    Start-Sleep -Milliseconds 500
  }
}

$rows = foreach ($s in $targets) {
  $def = $ServiceDefs[$s]
  $healthy = Test-ServiceHealth $def
  $listenPid = Get-ServicePid $def
  if ($listenPid) { $pidMap[$s] = $listenPid }
  [PSCustomObject]@{
    Service = $s
    Port = if ($def.Port -gt 0) { $def.Port } else { '-' }
    Healthy = $healthy
    Pid = $listenPid
    HealthUrl = if ($def.HealthUrl) { $def.HealthUrl } else { 'win32-hook' }
  }
}
Save-PidMap $pidMap
$rows | Format-Table -AutoSize
