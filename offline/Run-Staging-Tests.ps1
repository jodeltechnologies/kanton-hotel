# Test local KANTON components on Windows. No production credentials or data.
$ErrorActionPreference = 'Stop'
$node = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $node) {
    throw 'Node.js 24 or newer is required. Install the approved Windows runtime first.'
}
$major = [int]((& $node.Source --version).TrimStart('v').Split('.')[0])
if ($major -lt 24) { throw 'Node.js 24 or newer is required.' }
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$tests = @(Get-ChildItem -LiteralPath $dir -Filter '*.test.mjs' | ForEach-Object {$_.FullName})
if ($tests.Count -eq 0) { throw 'Staging tests not found.' }
& $node.Source --test @tests
if ($LASTEXITCODE -ne 0) { throw 'KANTON staging tests did not pass.' }
Write-Host 'KANTON local staging tests passed. No live hotel records were used.'
