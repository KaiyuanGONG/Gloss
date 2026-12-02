@echo off
setlocal
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; $out = ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 vps /opt/gloss-invite/bin/gloss-invite-admin login; if ($LASTEXITCODE -ne 0) { throw 'Could not reach the Gloss operator VPS over SSH.' }; $login = ($out -join [Environment]::NewLine | ConvertFrom-Json).login; $uri = [Uri]$login; if ($uri.Scheme -ne 'https' -or $uri.AbsolutePath -ne '/v1/admin' -or $uri.Fragment -notmatch '^#login=gla_[0-9a-f]{64}$') { throw 'Invalid admin login reply.' }; Start-Process -FilePath $uri.AbsoluteUri"
if errorlevel 1 pause
