<#
.SYNOPSIS
  Pluggable 4-mode Tunnel Manager for Gemigravity Streamable HTTP MCP (:3008).
  Decouples local 127.0.0.1:3008 MCP protocol stack from external tunnel providers,
  and safely handles shared Clash proxy (127.0.0.1:7897) trycloudflare.com HTTP 429 rate limits.

.PARAMETER Provider
  Tunnel provider mode:
    - auto             : named-cf (if token configured) -> tailscale-funnel (if logged in) -> local-only
    - named-cf         : Cloudflare Named Tunnel via CLOUDFLARE_TUNNEL_TOKEN / cf-tunnel-token.txt (immune to 429)
    - tailscale-funnel : Permanent *.ts.net HTTPS via Tailscale Funnel
    - quick-cf         : Direct anonymous Quick Tunnel fallback; immediately aborts with Exit Code 72 on HTTP 429
    - local-only       : Offline loopback verification + setup metadata generation

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\manage-mcp-tunnel.ps1 -Provider local-only
  powershell -ExecutionPolicy Bypass -File .\manage-mcp-tunnel.ps1 -Provider auto
#>
param(
  [ValidateSet('auto', 'named-cf', 'tailscale-funnel', 'quick-cf', 'local-only')]
  [string]$Provider = 'auto',
  [int]$Port = 3008,
  [string]$SuperDir = '',
  [string]$NamedPublicBaseUrl = '',
  [switch]$RunForeground
)

$ErrorActionPreference = 'Stop'

# Ensure System.Net.Http is loaded on Windows PowerShell 5.1 (.NET Framework 4.x)
try {
  Add-Type -AssemblyName System.Net.Http -ErrorAction SilentlyContinue
} catch {}

$HarnessRoot = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not $SuperDir) {
  if ($env:MCP_SUPERASSISTANT_DIR -and $env:MCP_SUPERASSISTANT_DIR.Trim()) {
    $SuperDir = $env:MCP_SUPERASSISTANT_DIR.Trim()
  } else {
    $HomeDir = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
    $SuperDir = Join-Path $HomeDir 'mcp-superassistant'
  }
}
if (-not (Test-Path $SuperDir)) {
  New-Item -ItemType Directory -Path $SuperDir -Force | Out-Null
}

$SecretFile = Join-Path $SuperDir 'streamable-mcp-secret.json'
$ActiveMetaFile = Join-Path $SuperDir 'active-streamable-mcp.json'
$SetupDocFile = Join-Path $SuperDir 'GEMINI_NATIVE_MCP_SETUP.md'
$ArtifactSetupDocFile = Join-Path (Join-Path $HarnessRoot 'artifacts') 'GEMINI_NATIVE_MCP_SETUP.md'
$CloudflaredExe = 'C:\Program Files (x86)\cloudflared\cloudflared.exe'
if (-not (Test-Path $CloudflaredExe)) {
  $cfCmd = Get-Command cloudflared -ErrorAction SilentlyContinue
  if ($cfCmd) { $CloudflaredExe = $cfCmd.Source }
}
$TailscaleExe = 'C:\Program Files\Tailscale\tailscale.exe'
if (-not (Test-Path $TailscaleExe)) {
  $tsCmd = Get-Command tailscale -ErrorAction SilentlyContinue
  if ($tsCmd) { $TailscaleExe = $tsCmd.Source }
}

function Write-Utf8NoBom([string]$FilePath, [string]$Content) {
  $dir = Split-Path -Parent $FilePath
  if ($dir -and -not (Test-Path $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
  }
  $lfContent = $Content -replace "`r`n", "`n"
  [System.IO.File]::WriteAllText($FilePath, $lfContent, [System.Text.UTF8Encoding]::new($false))
}

function Invoke-LoopbackHealth([int]$TargetPort) {
  $uri = "http://127.0.0.1:$TargetPort/healthz"

  # Path 1: HttpWebRequest with $req.Proxy = $null (works natively on PS 5.1 & PS 7, 100% bypasses Clash 127.0.0.1:7897)
  try {
    $req = [System.Net.WebRequest]::Create($uri)
    $req.Method = 'GET'
    $req.Proxy = $null
    $req.Timeout = 3000
    if ($req -is [System.Net.HttpWebRequest]) {
      $req.ReadWriteTimeout = 3000
      $req.KeepAlive = $false
    }
    $resp = $req.GetResponse()
    try {
      $code = [int]$resp.StatusCode
      if ($code -ge 200 -and $code -lt 300) {
        $stream = $resp.GetResponseStream()
        $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)
        try {
          $body = $reader.ReadToEnd()
          if ($body) { return ($body | ConvertFrom-Json) }
        } finally {
          $reader.Dispose()
        }
      }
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
    $client.Timeout = [TimeSpan]::FromSeconds(3)
    try {
      $resp2 = $client.GetAsync($uri).GetAwaiter().GetResult()
      if (-not $resp2.IsSuccessStatusCode) { return $null }
      $body2 = $resp2.Content.ReadAsStringAsync().GetAwaiter().GetResult()
      return ($body2 | ConvertFrom-Json)
    } finally {
      $client.Dispose()
      $handler.Dispose()
    }
  } catch {
    return $null
  }
}

function Get-OrCreateStreamableSecret([int]$TargetPort) {
  if (Test-Path $SecretFile) {
    try {
      $obj = Get-Content -Path $SecretFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($obj -and $obj.secretKey -and $obj.secretKey.Trim().Length -ge 32) {
        return $obj.secretKey.Trim()
      }
    } catch {}
  }
  $bytes = New-Object byte[] 24
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $hex = ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
  $payload = [ordered]@{
    secretKey = $hex
    port      = $TargetPort
    host      = '127.0.0.1'
    createdAt = (Get-Date).ToUniversalTime().ToString('o')
    updatedAt = (Get-Date).ToUniversalTime().ToString('o')
  } | ConvertTo-Json -Depth 4
  Write-Utf8NoBom -FilePath $SecretFile -Content ($payload + "`n")
  return $hex
}

function Write-StreamableMetadata(
  [string]$ActiveProvider,
  [string]$PublicBaseUrl,
  [string]$SecretKey,
  [bool]$HubHealthy,
  [int]$ToolsCount,
  [string]$Notes = ''
) {
  $localEndpoint = "http://127.0.0.1:$Port/mcp/$SecretKey"
  $localBearerEndpoint = "http://127.0.0.1:$Port/mcp"
  $publicEndpoint = if ($PublicBaseUrl) { ($PublicBaseUrl.TrimEnd('/') + "/mcp/$SecretKey") } else { '' }
  $publicBearerEndpoint = if ($PublicBaseUrl) { ($PublicBaseUrl.TrimEnd('/') + "/mcp") } else { '' }

  $meta = [ordered]@{
    ok                   = $true
    provider             = $ActiveProvider
    serviceName          = 'streamable-3008'
    port                 = $Port
    hubHealthy           = $HubHealthy
    toolsCount           = $ToolsCount
    localHealthz         = "http://127.0.0.1:$Port/healthz"
    localMcpPathUrl      = $localEndpoint
    localMcpBearerUrl    = $localBearerEndpoint
    publicBaseUrl        = $PublicBaseUrl
    publicMcpPathUrl     = $publicEndpoint
    publicMcpBearerUrl   = $publicBearerEndpoint
    secretFile           = $SecretFile
    updatedAt            = (Get-Date).ToUniversalTime().ToString('o')
    notes                = $Notes
  }
  Write-Utf8NoBom -FilePath $ActiveMetaFile -Content (($meta | ConvertTo-Json -Depth 5) + "`n")

  $displayUrl = if ($publicEndpoint) { $publicEndpoint } else { $localEndpoint }
  $hubHealthyStr = if ($HubHealthy) { 'True' } else { 'False' }

  # Single-quoted literal here-string prevents PowerShell backtick/$-escape/tab (`t) corruption completely
  $docTemplate = @'
# Gemini Web Native Streamable HTTP `/mcp` Setup Guide (v0.5)

- **Active Provider**: `{{ACTIVE_PROVIDER}}`
- **Service Name**: `streamable-3008`
- **Local Hub Health**: `{{HUB_HEALTHY}}` (`http://127.0.0.1:{{PORT}}/healthz`, tools: `{{TOOLS_COUNT}}`)
- **Local Path-Auth Endpoint**: `{{LOCAL_ENDPOINT}}`
- **Local Bearer-Auth Endpoint**: `{{LOCAL_BEARER_ENDPOINT}}` (`Authorization: Bearer {{SECRET_KEY}}`)
- **Active Remote / Mount URL**: `{{DISPLAY_URL}}`
- **Metadata File**: `{{ACTIVE_META_FILE}}`

## 1. Mounting Native `/mcp` in Gemini Web
1. Ensure local hub `streamable-3008` (`:3008`) is running:
   ```powershell
   powershell -ExecutionPolicy Bypass -File D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\harness-services.ps1 start -Services streamable-3008
   ```
2. Expose `:3008` via **Cloudflare Named Tunnel** (`-Provider named-cf`, immune to `trycloudflare.com` `429`) or **Tailscale Funnel** (`-Provider tailscale-funnel`):
   ```powershell
   $env:CLOUDFLARE_TUNNEL_TOKEN = "<YOUR_CF_NAMED_TUNNEL_TOKEN>"
   powershell -ExecutionPolicy Bypass -File D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\manage-mcp-tunnel.ps1 -Provider named-cf -NamedPublicBaseUrl "https://mcp.yourdomain.com"
   ```
3. In Gemini Web MCP / Connected Apps settings, add the Streamable HTTP Server URL:
   - **Path-Key Mode (zero header UI required)**: `<PUBLIC_HTTPS_BASE>/mcp/{{SECRET_KEY}}`
   - **Bearer Mode**: `<PUBLIC_HTTPS_BASE>/mcp` with header `Authorization: Bearer {{SECRET_KEY}}`
4. Once mounted on a Gemini Web tab (`window.__mcpNativeStreamableMounted = true` or native MCP chip detected), `supervisor_content.js` **automatically disables DOM `<system>` instructions injection** on that tab while keeping `:3006` available in parallel for AI Studio Build.

## 2. Clash Direct Routing Rules (Bypass Shared Proxy 127.0.0.1:7897 for Tunnel Daemons)
Add the following rules to your Clash profile so `cloudflared.exe` connects directly without hitting shared-exit `status 429` rate limits:
```yaml
rules:
  - PROCESS-NAME,cloudflared.exe,DIRECT
  - DOMAIN-SUFFIX,argotunnel.com,DIRECT
  - DOMAIN-SUFFIX,cfargotunnel.com,DIRECT
```
*(Note: `manage-mcp-tunnel.ps1` clears `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` strictly inside the `cloudflared.exe` child process scope and never modifies your system-wide Clash proxy).*
'@

  $doc = $docTemplate.
    Replace('{{ACTIVE_PROVIDER}}', [string]$ActiveProvider).
    Replace('{{HUB_HEALTHY}}', $hubHealthyStr).
    Replace('{{PORT}}', [string]$Port).
    Replace('{{TOOLS_COUNT}}', [string]$ToolsCount).
    Replace('{{LOCAL_ENDPOINT}}', $localEndpoint).
    Replace('{{LOCAL_BEARER_ENDPOINT}}', $localBearerEndpoint).
    Replace('{{SECRET_KEY}}', $SecretKey).
    Replace('{{DISPLAY_URL}}', $displayUrl).
    Replace('{{ACTIVE_META_FILE}}', $ActiveMetaFile)

  Write-Utf8NoBom -FilePath $SetupDocFile -Content ($doc + "`n")
  try {
    Write-Utf8NoBom -FilePath $ArtifactSetupDocFile -Content ($doc + "`n")
  } catch {}
  return $meta
}

function Get-NamedCfToken {
  if ($env:CLOUDFLARE_TUNNEL_TOKEN -and $env:CLOUDFLARE_TUNNEL_TOKEN.Trim()) {
    return $env:CLOUDFLARE_TUNNEL_TOKEN.Trim()
  }
  foreach ($cand in @((Join-Path $SuperDir 'cf-tunnel-token.txt'), (Join-Path $HarnessRoot 'cf-tunnel-token.txt'))) {
    if (Test-Path $cand) {
      $t = (Get-Content -Path $cand -Raw -Encoding UTF8).Trim()
      if ($t) { return $t }
    }
  }
  return ''
}

function New-CleanProxyStartInfo([string]$ExePath, [string[]]$ArgList) {
  $psi = [System.Diagnostics.ProcessStartInfo]::new()
  $psi.FileName = $ExePath
  $psi.Arguments = ($ArgList | ForEach-Object {
    if ($_ -match '\s') { '"' + $_ + '"' } else { $_ }
  }) -join ' '
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true
  foreach ($proxyVar in @('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy')) {
    if ($psi.EnvironmentVariables.ContainsKey($proxyVar)) {
      $psi.EnvironmentVariables.Remove($proxyVar)
    }
  }
  return $psi
}

# Step 1: Probe local 127.0.0.1:3008 health (auto-start hub if needed and node is present)
$health = Invoke-LoopbackHealth -TargetPort $Port
if (-not $health) {
  $hubScript = Join-Path $HarnessRoot 'streamable-mcp-hub.mjs'
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if ((Test-Path $hubScript) -and $nodeCmd) {
    $svcScript = Join-Path $HarnessRoot 'harness-services.ps1'
    if ($IsWindows -or $env:OS -eq 'Windows_NT') {
      try {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $svcScript start -Services streamable-3008 | Out-Null
      } catch {}
    }
    Start-Sleep -Milliseconds 800
    $health = Invoke-LoopbackHealth -TargetPort $Port
  }
}

$hubHealthy = [bool]($health -and $health.ok)
$toolsCount = if ($health -and $null -ne $health.toolsCount) { [int]$health.toolsCount } else { 0 }
$secretKey = Get-OrCreateStreamableSecret -TargetPort $Port

# Step 2: Resolve provider chain
$effectiveProvider = $Provider
$cfToken = Get-NamedCfToken

if ($effectiveProvider -eq 'auto') {
  if ($cfToken -and (Test-Path $CloudflaredExe)) {
    $effectiveProvider = 'named-cf'
  } elseif (Test-Path $TailscaleExe) {
    $effectiveProvider = 'tailscale-funnel'
  } else {
    $effectiveProvider = 'local-only'
  }
}

if ($effectiveProvider -eq 'named-cf') {
  if (-not $cfToken) {
    Write-Host "[manage-mcp-tunnel] CLOUDFLARE_TUNNEL_TOKEN / cf-tunnel-token.txt not found." -ForegroundColor Yellow
    Write-Host "  Configure Named Tunnel pointing to http://127.0.0.1:$Port and save token to: $(Join-Path $SuperDir 'cf-tunnel-token.txt')"
    Write-Host "  Clash direct rules: PROCESS-NAME,cloudflared.exe,DIRECT | DOMAIN-SUFFIX,argotunnel.com,DIRECT"
    exit 2
  }
  if (-not (Test-Path $CloudflaredExe)) {
    throw "[manage-mcp-tunnel] cloudflared binary not found at $CloudflaredExe"
  }
  $publicUrl = if ($NamedPublicBaseUrl) { $NamedPublicBaseUrl } else { $env:HARNESS_CF_NAMED_PUBLIC_URL }
  $meta = Write-StreamableMetadata -ActiveProvider 'named-cf' -PublicBaseUrl ([string]$publicUrl) -SecretKey $secretKey -HubHealthy $hubHealthy -ToolsCount $toolsCount -Notes 'Cloudflare Named Tunnel (HTTP/2, child-scoped proxy cleared)'
  Write-Host "[manage-mcp-tunnel] Metadata written to $ActiveMetaFile and $SetupDocFile"

  if (-not $RunForeground) {
    $psi = New-CleanProxyStartInfo -ExePath $CloudflaredExe -ArgList @('tunnel', '--no-autoupdate', '--protocol', 'http2', 'run', '--token', $cfToken)
    $proc = [System.Diagnostics.Process]::Start($psi)
    Start-Sleep -Seconds 2
    if ($proc.HasExited) {
      $errOut = $proc.StandardError.ReadToEnd()
      throw "[manage-mcp-tunnel] cloudflared named tunnel exited early (code=$($proc.ExitCode)): $errOut"
    }
    Write-Host "[manage-mcp-tunnel] Started cloudflared Named Tunnel background process (PID=$($proc.Id))."
    exit 0
  }

  $backoffSec = 2
  while ($true) {
    Write-Host "[manage-mcp-tunnel] Starting cloudflared Named Tunnel (http2, clean child proxy env)..."
    $psi = New-CleanProxyStartInfo -ExePath $CloudflaredExe -ArgList @('tunnel', '--no-autoupdate', '--protocol', 'http2', 'run', '--token', $cfToken)
    $proc = [System.Diagnostics.Process]::Start($psi)
    $proc.WaitForExit()
    Write-Host "[manage-mcp-tunnel] cloudflared exited (code=$($proc.ExitCode)); reconnecting in ${backoffSec}s..." -ForegroundColor Yellow
    Start-Sleep -Seconds $backoffSec
    $backoffSec = [Math]::Min(60, $backoffSec * 2)
  }
}

if ($effectiveProvider -eq 'tailscale-funnel') {
  if (-not (Test-Path $TailscaleExe)) {
    if ($Provider -eq 'auto') {
      $effectiveProvider = 'local-only'
    } else {
      throw "[manage-mcp-tunnel] tailscale.exe not found at $TailscaleExe"
    }
  } else {
    $tsJsonRaw = ''
    try {
      $tsJsonRaw = (& $TailscaleExe status --json 2>$null) -join "`n"
    } catch {}
    $tsStatus = $null
    if ($tsJsonRaw) {
      try { $tsStatus = $tsJsonRaw | ConvertFrom-Json } catch {}
    }
    $backendState = if ($tsStatus -and $tsStatus.BackendState) { [string]$tsStatus.BackendState } else { 'NoState' }
    if ($backendState -in @('NoState', 'NeedsLogin', 'Stopped')) {
      Write-Host "[manage-mcp-tunnel] Tailscale state is '$backendState'. Run: `"$TailscaleExe`" login" -ForegroundColor Yellow
      if ($Provider -eq 'auto') {
        Write-Host "[manage-mcp-tunnel] Auto mode falling back smoothly to 'local-only'."
        $effectiveProvider = 'local-only'
      } else {
        Write-StreamableMetadata -ActiveProvider 'tailscale-needs-login' -PublicBaseUrl '' -SecretKey $secretKey -HubHealthy $hubHealthy -ToolsCount $toolsCount -Notes "Tailscale BackendState=$backendState; run 'tailscale login' then re-run." | Out-Null
        exit 3
      }
    } else {
      & $TailscaleExe funnel --bg $Port | Out-Null
      $dnsName = if ($tsStatus.Self -and $tsStatus.Self.DNSName) { ([string]$tsStatus.Self.DNSName).TrimEnd('.') } else { '' }
      $pubBase = if ($dnsName) { "https://$dnsName" } else { '' }
      $meta = Write-StreamableMetadata -ActiveProvider 'tailscale-funnel' -PublicBaseUrl $pubBase -SecretKey $secretKey -HubHealthy $hubHealthy -ToolsCount $toolsCount -Notes 'Tailscale Funnel background HTTPS mounted'
      Write-Host "[manage-mcp-tunnel] Mounted Tailscale Funnel -> $($meta.publicMcpPathUrl)"
      exit 0
    }
  }
}

if ($effectiveProvider -eq 'quick-cf') {
  if (-not (Test-Path $CloudflaredExe)) {
    throw "[manage-mcp-tunnel] cloudflared binary not found at $CloudflaredExe"
  }
  Write-Host "[manage-mcp-tunnel] Starting explicit Quick Tunnel probe (clean child proxy env, zero-retry on HTTP 429)..."
  $psi = New-CleanProxyStartInfo -ExePath $CloudflaredExe -ArgList @('tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', "http://127.0.0.1:$Port")
  $proc = [System.Diagnostics.Process]::Start($psi)
  $deadline = (Get-Date).AddSeconds(25)
  $quickUrl = ''

  while ((Get-Date) -lt $deadline -and -not $proc.HasExited) {
    while (-not $proc.StandardError.EndOfStream) {
      $line = $proc.StandardError.ReadLine()
      if (-not $line) { break }
      if ($line -match 'status\s*429|429\s+Too\s+Many\s+Requests|quick\s+tunnel\s+provisioning\s+failed|failed\s+to\s+unmarshal\s+quick\s+Tunnel') {
        try { $proc.Kill() } catch {}
        Write-Host "[manage-mcp-tunnel] ABORT (Exit 72): Cloudflare Quick Tunnel hit HTTP 429 rate-limit ($line)." -ForegroundColor Red
        Write-Host "  Switch immediately to Named Tunnel (-Provider named-cf with CLOUDFLARE_TUNNEL_TOKEN) or Tailscale Funnel (-Provider tailscale-funnel)."
        Write-StreamableMetadata -ActiveProvider 'quick-cf-rate-limited-429' -PublicBaseUrl '' -SecretKey $secretKey -HubHealthy $hubHealthy -ToolsCount $toolsCount -Notes 'Quick Tunnel blocked by HTTP 429; use named-cf or tailscale-funnel.' | Out-Null
        exit 72
      }
      if ($line -match '(https://[a-zA-Z0-9-]+\.trycloudflare\.com)') {
        $quickUrl = $Matches[1]
        break
      }
    }
    if ($quickUrl) { break }
    Start-Sleep -Milliseconds 200
  }

  if (-not $quickUrl) {
    $remErr = ''
    try { $remErr = $proc.StandardError.ReadToEnd() } catch {}
    if ($remErr -match 'status\s*429|429\s+Too\s+Many\s+Requests|quick\s+tunnel\s+provisioning\s+failed') {
      try { if (-not $proc.HasExited) { $proc.Kill() } } catch {}
      Write-Host "[manage-mcp-tunnel] ABORT (Exit 72): Cloudflare Quick Tunnel hit HTTP 429 rate-limit." -ForegroundColor Red
      exit 72
    }
    try { if (-not $proc.HasExited) { $proc.Kill() } } catch {}
    throw "[manage-mcp-tunnel] Quick Tunnel did not yield a trycloudflare.com URL within 25s. Stderr: $remErr"
  }

  $meta = Write-StreamableMetadata -ActiveProvider 'quick-cf' -PublicBaseUrl $quickUrl -SecretKey $secretKey -HubHealthy $hubHealthy -ToolsCount $toolsCount -Notes "Quick Tunnel active (PID=$($proc.Id))"
  Write-Host "[manage-mcp-tunnel] Quick Tunnel ready -> $($meta.publicMcpPathUrl)"
  exit 0
}

# Default / local-only mode
$meta = Write-StreamableMetadata -ActiveProvider 'local-only' -PublicBaseUrl '' -SecretKey $secretKey -HubHealthy $hubHealthy -ToolsCount $toolsCount -Notes 'Offline loopback Streamable HTTP verified on 127.0.0.1'
Write-Host "[manage-mcp-tunnel] Provider=local-only | Service=streamable-3008 | HubHealthy=$hubHealthy | ToolsCount=$toolsCount | LocalEndpoint=$($meta.localMcpPathUrl)"
Write-Host "[manage-mcp-tunnel] Wrote $ActiveMetaFile and $SetupDocFile"
exit 0
