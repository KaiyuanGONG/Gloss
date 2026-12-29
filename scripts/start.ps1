param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$glossRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $glossRoot
$glossNode = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $glossNode) { throw 'Install Node.js 22.12 or newer, then run Start-Gloss.cmd again.' }
$glossConfig = & $glossNode (Join-Path $PSScriptRoot 'start-config.mjs') --launch
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$glossPort = ($glossConfig -split ' ', 2)[0]
$glossUrl = "http://127.0.0.1:$glossPort"
try { $health = Invoke-RestMethod "$glossUrl/api/health" -MaximumRedirection 0 -TimeoutSec 2 } catch { $health = $null }
if ($health -and $health.app -eq 'gloss-local') {
  if (-not $NoBrowser) { Start-Process $glossUrl }
  Write-Output "Gloss is ready: $glossUrl"
  exit 0
}
& $glossNode (Join-Path $PSScriptRoot 'start-config.mjs') --ensure-dependencies
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
& $glossNode (Join-Path $PSScriptRoot 'start-build.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Build failed. See the output above.' }
New-Item -ItemType Directory -Force -Path 'data' | Out-Null
$glossServer = Join-Path $glossRoot 'server\index.mjs'
$glossProcess = Start-Process -FilePath $glossNode -ArgumentList ('"' + $glossServer + '" --port=' + $glossPort) -WorkingDirectory $glossRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $glossRoot 'data\server.log') -RedirectStandardError (Join-Path $glossRoot 'data\server-error.log') -PassThru
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 300
  try { $health = Invoke-RestMethod "$glossUrl/api/health" -MaximumRedirection 0 -TimeoutSec 1 } catch { $health = $null }
  if ($health -and $health.app -eq 'gloss-local') {
    if (-not $glossProcess.HasExited) { $glossProcess.Id | Set-Content -LiteralPath 'data\server.pid' -Encoding ascii }
    if (-not $NoBrowser) { Start-Process $glossUrl }
    Write-Output "Gloss is ready: $glossUrl"
    exit 0
  }
  if ($glossProcess.HasExited) { break }
}
$glossCode = Select-String -LiteralPath 'data\server-error.log' -Pattern '\b(EACCES|EADDRINUSE)\b' -ErrorAction SilentlyContinue | Select-Object -First 1
if ($glossCode) { throw "Cannot listen on $glossUrl ($($glossCode.Matches[0].Value)). Set PORT in .env to a free, unreserved port." }
throw "Gloss did not start at $glossUrl. See data\server-error.log."
