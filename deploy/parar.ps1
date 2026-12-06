# Atalho manual: desliga o servidor (o acesso pelo dominio e pelo app para ate ligar de novo).
Stop-ScheduledTask -TaskName 'LGTV Controller' -ErrorAction SilentlyContinue
Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
