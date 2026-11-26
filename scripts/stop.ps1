$ErrorActionPreference = 'Stop'
$glossRoot = Split-Path -Parent $PSScriptRoot
$glossPidFile = Join-Path $glossRoot 'data\server.pid'
if (-not (Test-Path -LiteralPath $glossPidFile)) { Write-Output 'Gloss is not running.'; exit 0 }
$glossProcessId = [int](Get-Content -LiteralPath $glossPidFile)
$glossProcessInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $glossProcessId"
$glossExpectedScript = Join-Path $glossRoot 'server\index.mjs'
if ($glossProcessInfo -and $glossProcessInfo.Name -eq 'node.exe' -and $glossProcessInfo.CommandLine.Contains($glossExpectedScript)) {
  Stop-Process -Id $glossProcessId
  Write-Output 'Gloss stopped.'
} elseif ($glossProcessInfo) { throw 'The PID belongs to another process. It was not stopped.' }
Remove-Item -LiteralPath $glossPidFile
