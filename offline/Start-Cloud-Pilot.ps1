# Start only after the developer confirms registration in staging.
$ErrorActionPreference = 'Stop'
$device = Join-Path $env:LOCALAPPDATA 'KantonHotelPilot\device-private.json'
if (-not (Test-Path -LiteralPath $device)) { throw 'Prepare and register the device first.' }
$env:KANTON_PILOT_DEVICE_FILE = $device
try { & (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'Start-Pilot.ps1') }
finally { Remove-Item Env:KANTON_PILOT_DEVICE_FILE -ErrorAction SilentlyContinue }
