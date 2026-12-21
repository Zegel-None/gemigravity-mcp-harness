$ErrorActionPreference = 'Stop'
$env:PYTHONUTF8 = '1'
$env:PYTHONIOENCODING = 'utf-8'
$env:NO_PROXY = 'localhost,127.0.0.1,::1'
$RepoRoot = Split-Path -Parent $PSScriptRoot
& 'C:\Python315\python.exe' -u (Join-Path $RepoRoot 'supervisor\bridge\server.py') --bridge-only
