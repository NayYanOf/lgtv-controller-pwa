# Atalho manual: liga o servidor (se ainda nao estiver rodando) e abre o painel de PINs.
$task = 'LGTV Controller'
$up = { [bool](Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue) }
if (-not (& $up)) {
  Start-ScheduledTask -TaskName $task
  for ($i = 0; $i -lt 20 -and -not (& $up); $i++) { Start-Sleep -Milliseconds 500 }
}
Start-Process 'http://127.0.0.1:8790'
