# Generate a synthetic-device registration manifest. No real credentials.
$ErrorActionPreference = 'Stop'
$d = Join-Path $env:LOCALAPPDATA 'KantonHotelPilot'
$db = Join-Path $d 'kanton-synthetic-pilot.sqlite'
$node = Get-Command node.exe -ErrorAction Stop
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
& $node.Source (Join-Path $dir 'pilot-setup.mjs') $db
if ($LASTEXITCODE -ne 0) { throw 'Pilot initialisation failed.' }
& $node.Source (Join-Path $dir 'pilot-device.mjs') $db
if ($LASTEXITCODE -ne 0) { throw 'Device registration preparation failed.' }
Invoke-Item $d
