$ErrorActionPreference = 'Stop'
$env:BEADS_USE_DAEMON = '0'
# Ensure real Python, rg, and bd precede WindowsApps stubs in PATH
$prepend = @(
  'C:\Python315',
  (Join-Path $env:USERPROFILE 'AppData\Local\Microsoft\WinGet\Links'),
  (Join-Path $env:USERPROFILE 'go\bin')
) | Where-Object { Test-Path $_ }
if ($prepend.Count -gt 0) {
  $env:PATH = ($prepend -join ';') + ';' + $env:PATH
}
$Supergateway = Join-Path $PSScriptRoot 'node_modules\supergateway\dist\index.js'
$Config = Join-Path $PSScriptRoot 'gateway-slot1.json'
& node $Supergateway --config $Config
