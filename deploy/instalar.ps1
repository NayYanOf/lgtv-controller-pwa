# Cria as tarefas (servidor e icone da bandeja, ao entrar no Windows) e o atalho "Controle LG" no menu Iniciar.
$deploy = $PSScriptRoot
$ps = (Get-Command powershell.exe).Source
$user = "$env:USERDOMAIN\$env:USERNAME"
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$srvSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
$a1 = New-ScheduledTaskAction -Execute $ps -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$deploy\servidor.ps1`""
Register-ScheduledTask -TaskName 'LGTV Controller' -Action $a1 -Trigger $trigger -Settings $srvSettings -Description 'Servidor do controle remoto LG (atras do Cloudflare Tunnel)' -Force | Out-Null
# icone da bandeja: pequeno programa nativo (C#) compilado aqui, sem depender do PowerShell
$exe = Join-Path $deploy 'LGTV-Tray.exe'
Get-CimInstance Win32_Process -Filter "Name='LGTV-Tray.exe'" -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 500
Add-Type -TypeDefinition (Get-Content (Join-Path $deploy 'tray.cs') -Raw -Encoding UTF8) -ReferencedAssemblies System.Windows.Forms, System.Drawing -OutputAssembly $exe -OutputType WindowsApplication
$a2 = New-ScheduledTaskAction -Execute $exe
Register-ScheduledTask -TaskName 'LGTV Tray' -Action $a2 -Trigger $trigger -Settings $srvSettings -Description 'Icone da bandeja do Controle LG' -Force | Out-Null
$sh = New-Object -ComObject WScript.Shell
$lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Controle LG.lnk'
$l = $sh.CreateShortcut($lnk)
$l.TargetPath = $ps
$l.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$deploy\abrir.ps1`""
$l.WorkingDirectory = $deploy
$l.IconLocation = (Join-Path $deploy 'icone.ico')
$l.Description = 'Liga o servidor, mostra o icone na bandeja e abre o painel de PINs'
$l.WindowStyle = 7
$l.Save()
# remove os atalhos antigos da Area de Trabalho
foreach ($n in 'Controle LG - Abrir', 'Controle LG - Parar') { Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('Desktop')) "$n.lnk") -ErrorAction SilentlyContinue }
Write-Output "Tarefas criadas e atalho '$lnk' no menu Iniciar."
