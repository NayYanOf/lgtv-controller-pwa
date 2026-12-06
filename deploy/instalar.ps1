# Cria a tarefa que sobe o servidor ao entrar no Windows (reinicia se cair) e os atalhos na Area de Trabalho.
$deploy = $PSScriptRoot
$task = 'LGTV Controller'
$ps = (Get-Command powershell.exe).Source
$action = New-ScheduledTaskAction -Execute $ps -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$deploy\servidor.ps1`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings -Description 'Servidor do controle remoto LG (atras do Cloudflare Tunnel)' -Force | Out-Null
$sh = New-Object -ComObject WScript.Shell
$desk = [Environment]::GetFolderPath('Desktop')
foreach ($s in @(@('Controle LG - Abrir', 'abrir.ps1', 'Liga o servidor e abre o painel de PINs'), @('Controle LG - Parar', 'parar.ps1', 'Desliga o servidor'))) {
  $l = $sh.CreateShortcut((Join-Path $desk ($s[0] + '.lnk')))
  $l.TargetPath = $ps
  $l.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$deploy\$($s[1])`""
  $l.WorkingDirectory = $deploy
  $l.Description = $s[2]
  $l.WindowStyle = 7
  $l.Save()
}
Write-Output "Tarefa '$task' criada e atalhos na Area de Trabalho."
