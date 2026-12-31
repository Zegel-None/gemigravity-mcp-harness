<#
.SYNOPSIS
  Permanently prevents Windows Hyper-V / WSL2 / WinNAT from reserving Gemigravity MCP Harness ports
  (3000, 3006, 3008, 17755, 17881) by moving IPv4/IPv6 TCP dynamic port ranges to 49152-65535
  and restarting winnat to immediately release any currently excluded ports.
.EXAMPLE
  pwsh -NoProfile -ExecutionPolicy Bypass -File fix-winnat-ports.ps1 -CheckOnly
  pwsh -NoProfile -ExecutionPolicy Bypass -File fix-winnat-ports.ps1 -Ensure -Elevate
#>
param(
  [switch]$CheckOnly,
  [switch]$Ensure,
  [switch]$Elevate,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'

$HarnessRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $HarnessRoot
$PolicyPath = Join-Path $RepoRoot 'config\harness-policy.json'

function Get-HarnessPorts {
  $ports = [System.Collections.Generic.List[int]]::new()
  [void]$ports.Add(3000)
  if (Test-Path $PolicyPath) {
    try {
      $policy = Get-Content -Path $PolicyPath -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($policy.ports) {
        foreach ($prop in $policy.ports.PSObject.Properties) {
          $p = [int]$prop.Value
          if ($p -gt 0 -and -not $ports.Contains($p)) { [void]$ports.Add($p) }
        }
      }
    } catch {}
  }
  foreach ($fallback in @(3006, 3008, 17755, 17881)) {
    if (-not $ports.Contains($fallback)) { [void]$ports.Add($fallback) }
  }
  return ($ports | Sort-Object)
}

function Get-ExcludedTcpRanges {
  $ranges = @()
  $lines = & netsh.exe interface ipv4 show excludedportrange protocol=tcp 2>$null
  foreach ($line in $lines) {
    if ($line -match '^\s*(\d+)\s+(\d+)\s*(\*)?\s*$') {
      $ranges += [PSCustomObject]@{
        Start = [int]$Matches[1]
        End = [int]$Matches[2]
        Admin = ($Matches[3] -eq '*')
      }
    }
  }
  return $ranges
}

function Get-DynamicPortStart([ValidateSet('ipv4', 'ipv6')][string]$Family) {
  $lines = & netsh.exe int $Family show dynamicport tcp 2>$null
  foreach ($line in $lines) {
    if ($line -match 'Start Port\s*:\s*(\d+)') {
      return [int]$Matches[1]
    }
  }
  foreach ($line in $lines) {
    if ($line -match '[:\uFF1A]\s*(\d+)\s*$') {
      return [int]$Matches[1]
    }
  }
  return 0
}

function Get-PortAudit {
  $ports = Get-HarnessPorts
  $ranges = Get-ExcludedTcpRanges
  $blocked = @()
  foreach ($p in $ports) {
    $hit = $ranges | Where-Object { $p -ge $_.Start -and $p -le $_.End } | Select-Object -First 1
    if ($hit) {
      $blocked += [PSCustomObject]@{
        Port = $p
        Range = "$($hit.Start)-$($hit.End)"
        Admin = $hit.Admin
      }
    }
  }
  $v4Start = Get-DynamicPortStart 'ipv4'
  $v6Start = Get-DynamicPortStart 'ipv6'
  return [PSCustomObject]@{
    Ports = $ports
    Blocked = $blocked
    Ipv4DynamicStart = $v4Start
    Ipv6DynamicStart = $v6Start
    NeedsFix = ($blocked.Count -gt 0 -or $v4Start -lt 49152 -or $v6Start -lt 49152)
  }
}

function Test-IsAdministrator {
  try {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch {
    return $false
  }
}

$audit = Get-PortAudit

if ($CheckOnly) {
  Write-Output ("Dynamic TCP start: IPv4={0}, IPv6={1} (target >= 49152)" -f $audit.Ipv4DynamicStart, $audit.Ipv6DynamicStart)
  if ($audit.Blocked.Count -gt 0) {
    $desc = ($audit.Blocked | ForEach-Object { "$($_.Port) in $($_.Range)" }) -join ', '
    Write-Output "[BLOCKED] Windows WinNAT excludedportrange blocks Harness port(s): $desc"
    exit 2
  }
  if ($audit.NeedsFix) {
    Write-Output "[WARN] Ports are free right now, but Windows TCP dynamic port start is < 49152 and may re-block 3000-3010 after reboot."
    exit 2
  }
  Write-Output ("[OK] All Harness ports ({0}) are clear and TCP dynamic range is permanently locked >= 49152." -f ($audit.Ports -join ', '))
  exit 0
}

if (-not $Force -and -not $audit.NeedsFix) {
  Write-Output ("[OK] All Harness ports ({0}) are clear (IPv4={1}, IPv6={2})." -f ($audit.Ports -join ', '), $audit.Ipv4DynamicStart, $audit.Ipv6DynamicStart)
  exit 0
}

if (-not (Test-IsAdministrator)) {
  if ($Elevate) {
    $pwshExe = (Get-Command pwsh -ErrorAction SilentlyContinue).Source
    if (-not $pwshExe) { $pwshExe = (Get-Command powershell -ErrorAction SilentlyContinue).Source }
    $quotedScriptPath = '"' + $MyInvocation.MyCommand.Path + '"'
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $quotedScriptPath)
    if ($Ensure) { $argList += '-Ensure' }
    if ($Force) { $argList += '-Force' }
    Write-Output "[INFO] Requesting Windows UAC elevation to release blocked WinNAT ports and lock TCP dynamic range to 49152-65535..."
    try {
      $proc = Start-Process -FilePath $pwshExe -ArgumentList ($argList -join ' ') -Verb RunAs -Wait -PassThru
    } catch {
      [Console]::Error.WriteLine("[ERROR] Elevation cancelled or failed: $($_.Exception.Message)")
      exit 2
    }
    $post = Get-PortAudit
    if ($post.Blocked.Count -eq 0 -and -not $post.NeedsFix) {
      Write-Output ("[OK] Elevated WinNAT port fix succeeded (IPv4={0}, IPv6={1}, all ports clear)." -f $post.Ipv4DynamicStart, $post.Ipv6DynamicStart)
      exit 0
    }
    if ($post.Blocked.Count -eq 0) {
      Write-Output ("[WARN] Ports released, but dynamic start is IPv4={0}, IPv6={1}." -f $post.Ipv4DynamicStart, $post.Ipv6DynamicStart)
      exit 0
    }
    $desc = ($post.Blocked | ForEach-Object { "$($_.Port) in $($_.Range)" }) -join ', '
    [Console]::Error.WriteLine("[ERROR] Ports still blocked after elevation (rc=$($proc.ExitCode)): $desc")
    exit 2
  } else {
    $desc = if ($audit.Blocked.Count -gt 0) { ($audit.Blocked | ForEach-Object { "$($_.Port) in $($_.Range)" }) -join ', ' } else { "dynamicport start < 49152" }
    [Console]::Error.WriteLine("[NEED_ADMIN] Cannot repair WinNAT port exclusion without Administrator rights ($desc). Run fix-winnat-ports.ps1 -Elevate or the desktop Fix-WinNAT-Ports shortcut.")
    exit 2
  }
}

Write-Output "[1/4] Stopping winnat service..."
$winnatRunning = $false
try {
  $svc = Get-Service -Name 'winnat' -ErrorAction SilentlyContinue
  if ($svc -and $svc.Status -eq 'Running') {
    $winnatRunning = $true
    & net.exe stop winnat 2>&1 | Out-Host
  }
} catch {}

Write-Output "[2/4] Locking IPv4 & IPv6 TCP dynamic port ranges to 49152-65535 (permanent across reboots)..."
& netsh.exe int ipv4 set dynamicport tcp start=49152 num=16384 2>&1 | Out-Host
& netsh.exe int ipv6 set dynamicport tcp start=49152 num=16384 2>&1 | Out-Host

Write-Output "[3/4] Restarting winnat service..."
try {
  if ($winnatRunning -or (Get-Service -Name 'winnat' -ErrorAction SilentlyContinue)) {
    & net.exe start winnat 2>&1 | Out-Host
  }
} catch {}

Write-Output "[4/4] Verifying Harness ports..."
$final = Get-PortAudit
Write-Output ("Dynamic TCP start: IPv4={0}, IPv6={1}" -f $final.Ipv4DynamicStart, $final.Ipv6DynamicStart)
if ($final.Blocked.Count -gt 0) {
  $desc = ($final.Blocked | ForEach-Object { "$($_.Port) in $($_.Range)" }) -join ', '
  [Console]::Error.WriteLine("[WARN] Some port(s) remain in Windows excludedportrange (may require reboot for Hyper-V/WSL2 to drop old reservation): $desc")
  exit 2
}
Write-Output ("[OK] All Harness ports ({0}) are clear and protected across reboots." -f ($final.Ports -join ', '))
exit 0
