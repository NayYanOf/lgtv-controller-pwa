# Roda o servidor em primeiro plano, atras do tunel (so em 127.0.0.1). A tarefa agendada executa este arquivo.
$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $env:LOCALAPPDATA 'lgtv-controller'
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir 'server.log'
if ((Test-Path $log) -and (Get-Item $log).Length -gt 2MB) { Move-Item -Force $log "$log.old" }
$node = (Get-Command node -ErrorAction Stop).Source
$env:TRUST_PROXY = '1'
Set-Location $root
& cmd.exe /c "`"$node`" server.js >> `"$log`" 2>&1"
exit $LASTEXITCODE
