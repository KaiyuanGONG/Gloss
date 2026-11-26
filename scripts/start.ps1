param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$glossRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $glossRoot
$glossPort = 3210
if (Test-Path -LiteralPath '.env') {
  $portMatch = Get-Content -LiteralPath '.env' | Select-String '^PORT=(\d+)\s*$'
  if ($portMatch) { $glossPort = [int]$portMatch.Matches[0].Groups[1].Value }
}
$glossUrl = "http://127.0.0.1:$glossPort"
try { $health = Invoke-RestMethod "$glossUrl/api/health" -TimeoutSec 2 } catch { $health = $null }
if ($health -and $health.app -eq 'gloss-local') {
  if (-not $NoBrowser) { Start-Process $glossUrl }
  Write-Output "Gloss is ready: $glossUrl"
  exit 0
}
$glossNode = (Get-Command node.exe -ErrorAction Stop).Source
if ([int]((& $glossNode --version).TrimStart('v').Split('.')[0]) -lt 22) { throw 'Install Node.js 22 or newer, then run Start-Gloss.cmd again.' }
if (-not (Test-Path -LiteralPath 'node_modules')) { & npm.cmd ci --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' } }
& npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed. See the output above.' }
New-Item -ItemType Directory -Force -Path 'data' | Out-Null
$glossServer = Join-Path $glossRoot 'server\index.mjs'
$glossProcess = Start-Process -FilePath $glossNode -ArgumentList ('"' + $glossServer + '"') -WorkingDirectory $glossRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $glossRoot 'data\server.log') -RedirectStandardError (Join-Path $glossRoot 'data\server-error.log') -PassThru
$glossProcess.Id | Set-Content -LiteralPath 'data\server.pid' -Encoding ascii
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 300
  try { $health = Invoke-RestMethod "$glossUrl/api/health" -TimeoutSec 1 } catch { $health = $null }
  if ($health -and $health.app -eq 'gloss-local') {
    if (-not $NoBrowser) { Start-Process $glossUrl }
    Write-Output "Gloss is ready: $glossUrl"
    exit 0
  }
  if ($glossProcess.HasExited) { break }
}
throw 'Gloss did not start. See data\server-error.log. Another app may be using this port.'
