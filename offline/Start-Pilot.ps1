# Reception pilot launcher: test data only. Does not install a service or
# connect to the hotel network, Supabase, or production accounts.
$ErrorActionPreference = 'Stop'
$node = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $node) { throw 'Install a trusted Node.js 24 Windows runtime first.' }
$major = [int]((& $node.Source --version).TrimStart('v').Split('.')[0])
if ($major -lt 24) { throw 'Node.js 24 or newer is required.' }
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$data = Join-Path $env:LOCALAPPDATA 'KantonHotelPilot'
$db = Join-Path $data 'kanton-synthetic-pilot.sqlite'
New-Item -Type Directory -Force -Path $data | Out-Null
& $node.Source (Join-Path $dir 'pilot-setup.mjs') $db
if ($LASTEXITCODE -ne 0) { throw 'Could not initialise the synthetic pilot.' }
Write-Host 'Starting the synthetic-data pilot. Open http://127.0.0.1:3840 in your browser.'
Write-Host 'Keep this window open while testing. Ctrl+C stops the server.'
& $node.Source (Join-Path $dir 'local-server.mjs') $db
if ($LASTEXITCODE -ne 0) { throw 'The pilot server stopped with an error.' }
