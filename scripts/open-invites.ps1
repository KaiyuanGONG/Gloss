param([switch]$Check)
$ErrorActionPreference = 'Stop'
$sshOptions = @('-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=5')
$reply = & ssh @sshOptions -o LogLevel=QUIET vps /opt/gloss-invite/bin/gloss-invite-admin login
if ($LASTEXITCODE -eq 255) {
  $fallback = $env:GLOSS_INVITE_SSH_FALLBACK_HOST
  $envFile = Join-Path (Split-Path -Parent $PSScriptRoot) '.env'
  if (-not $fallback -and (Test-Path -LiteralPath $envFile)) {
    $entry = Select-String -LiteralPath $envFile -Pattern '^\s*GLOSS_INVITE_SSH_FALLBACK_HOST\s*=\s*([0-9.]+)\s*$' | Select-Object -Last 1
    if ($entry) { $fallback = $entry.Matches[0].Groups[1].Value }
  }
  $address = $null
  if ($fallback -and [Net.IPAddress]::TryParse($fallback, [ref]$address) -and $address.AddressFamily -eq 'InterNetwork') {
    Write-Host 'Using the alternate connection to the same Gloss VPS.'
    # Both addresses must present the host key already trusted for the primary VPS.
    $primary = & ssh -G vps | Select-String '^hostname (\S+)$' | Select-Object -First 1
    if (-not $primary) { throw 'Cannot determine the trusted SSH host for vps.' }
    $reply = & ssh @sshOptions -o ('HostKeyAlias=' + $primary.Matches[0].Groups[1].Value) -o ('HostName=' + $address) vps /opt/gloss-invite/bin/gloss-invite-admin login
  } else { throw 'Could not reach the Gloss operator VPS over SSH.' }
}
if ($LASTEXITCODE -ne 0) { throw 'Could not reach the Gloss operator VPS over SSH.' }
$login = [Uri](($reply -join [Environment]::NewLine | ConvertFrom-Json).login)
if ($login.Scheme -ne 'https' -or $login.UserInfo -or $login.Query -or $login.AbsolutePath -ne '/v1/admin' -or $login.Fragment -notmatch '^#login=(gla_[0-9a-f]{64})$') {
  throw 'Invalid admin login reply.'
}
if (-not $Check) {
  Start-Process -FilePath $login.AbsoluteUri
  exit 0
}
# Exercise the same single-use login and log out of this check's own session.
$origin = $login.GetLeftPart([UriPartial]::Authority)
$api = "$origin/v1/admin/api"
$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$request = @{ WebSession = $session; Headers = @{ Origin = $origin }; TimeoutSec = 20; MaximumRedirection = 0 }
$password = $login.Fragment.Substring(7)
Invoke-RestMethod "$api/login" @request -Method Post -ContentType 'application/json' -Body (@{password=$password} | ConvertTo-Json -Compress) | Out-Null
try {
  $overview = Invoke-RestMethod "$api/overview" @request
  if (-not ($overview.PSObject.Properties.Name -contains 'upstreamErrors')) { throw 'The dashboard did not return the current overview.' }
  Write-Output 'Gloss invitation admin: login and dashboard verified.'
} finally {
  Invoke-RestMethod "$api/logout" @request -Method Post -ContentType 'application/json' -Body '{}' | Out-Null
}
