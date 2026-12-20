param(
  [string]$Url = "https://gemini.google.com/app",
  [switch]$WatchMinimize = $true
)

$edgeCandidates = @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:LocalAppData\Microsoft\Edge\Application\msedge.exe"
)
$edgePath = $edgeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $edgePath) {
  throw "Microsoft Edge (msedge.exe) not found in standard locations."
}

$profileDir = Join-Path $PSScriptRoot "edge-worker-profile"
if (-not (Test-Path $profileDir)) {
  New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
}

$argsList = @(
  "--user-data-dir=$profileDir",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  "--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling",
  "--new-window",
  $Url
)

Start-Process -FilePath $edgePath -ArgumentList $argsList
Write-Host "Started Edge Worker window -> $Url (profile: $profileDir)"

if ($WatchMinimize) {
  $watchScript = Join-Path $PSScriptRoot "stealth\toggle-stealth-worker.py"
  Start-Process -FilePath "py" -ArgumentList @("-3.14", $watchScript, "watch-minimize") -WindowStyle Hidden
  Write-Host "Started watch-minimize daemon -> $watchScript"
}
