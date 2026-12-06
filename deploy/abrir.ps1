# Atalho do menu Iniciar: liga o servidor (se parado), garante o icone da bandeja e abre o painel de PINs.
$up = { [bool](Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue) }
if (-not (& $up)) {
  Start-ScheduledTask -TaskName 'LGTV Controller'
  for ($i = 0; $i -lt 20 -and -not (& $up); $i++) { Start-Sleep -Milliseconds 500 }
}
Start-ScheduledTask -TaskName 'LGTV Tray' -ErrorAction SilentlyContinue
Start-Process 'http://127.0.0.1:8790'
