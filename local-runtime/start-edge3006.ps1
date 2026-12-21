$ErrorActionPreference = 'Stop'
$env:NO_PROXY = 'localhost,127.0.0.1,::1'
$Supergateway = Join-Path $PSScriptRoot 'node_modules\supergateway\dist\index.js'
$Config = Join-Path $PSScriptRoot 'gateway-edge3006.json'
& 'C:\Program Files\nodejs\node.exe' $Supergateway --config $Config
