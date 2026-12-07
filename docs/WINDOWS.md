# Windows: inicialização, menu Iniciar e bandeja

## Instalar

Na pasta do projeto, depois de `npm install` (o `node` precisa estar no PATH):

```powershell
powershell -ExecutionPolicy Bypass -File deploy/instalar.ps1
```

O script não liga nada na hora: abra "Controle LG" no menu Iniciar (ou saia e entre no Windows). Ele pode ser executado de novo; substitui o que já existe. As tarefas e o atalho guardam caminhos absolutos, então **rode de novo se mover a pasta do projeto**.

## O que é criado

| Item | O que faz |
| --- | --- |
| Tarefa agendada `LGTV Controller` | Ao entrar no Windows, roda `deploy/servidor.ps1` escondido |
| Tarefa agendada `LGTV Tray` | Ao entrar no Windows, abre o ícone da bandeja |
| `deploy/LGTV-Tray.exe` | Compilado na instalação a partir de `deploy/tray.cs` (fica fora do git) |
| Atalho "Controle LG" no menu Iniciar | `LGTV-Tray.exe --open`, com o ícone `deploy/icone.ico` |

Como são tarefas de logon, o servidor **só roda depois que o usuário entra no Windows**, e para de responder se o PC suspender.

### Tarefas

Reiniciam até 5 vezes, com intervalo de 1 minuto, em caso de falha; não têm limite de tempo; rodam também na bateria; não abrem segunda instância. "Parar servidor" encerra com código 0, que não conta como falha, então o servidor continua parado.

### `servidor.ps1`

Define `TRUST_PROXY=1` (o servidor escuta só em `127.0.0.1`, para o túnel), roda `node server.js` e grava a saída em `%LOCALAPPDATA%\lgtv-controller\server.log` (ao passar de 2 MB, vira `server.log.old`).

## Atalho do menu Iniciar

Chama `LGTV-Tray.exe --open`, que:

1. liga o servidor, se estiver parado, e espera ele responder (até uns 12 s);
2. abre o painel de PINs (`http://127.0.0.1:8790`) no navegador padrão;
3. coloca o ícone na bandeja, se ainda não estiver lá. Se já estiver, só abre o painel.

## Ícone da bandeja

- **Duplo clique:** abre o painel.
- **Botão direito:** estado do servidor, "Abrir painel de PINs", "Parar servidor" ou "Ligar servidor", e "Fechar este ícone" (não para o servidor).
- O estado é conferido a cada 3 s testando a porta 8787.
- **Ligar** executa a tarefa `LGTV Controller` (`schtasks /run`).
- **Parar** pede ao painel (`POST /api/stop`, com o token lido da própria página). Se o servidor continuar de pé após uns 4 s, encerra a tarefa (`schtasks /end`).
- Há uma só instância (mutex `Local\LGTVControllerTrayExe`).
- Erros vão para `%LOCALAPPDATA%\lgtv-controller\tray.log`.

Também aceita `--start` e `--stop`, sem interface, e `--status` (responde `up` ou `down`; por ser um programa sem console, redirecione a saída para vê-la).

## Alterar

Edite `deploy/tray.cs` e rode `instalar.ps1` de novo: ele fecha o ícone aberto (o `.exe` em uso não pode ser sobrescrito), recompila e recria tarefas e atalho. Depois, abra o atalho do menu Iniciar.

Cuidados:

- A compilação usa `Add-Type` do Windows PowerShell, que **só aceita C# 5** (sem interpolação `$"..."`, `?.` ou `nameof`). Rode o script com `powershell`, não `pwsh`.
- Portas (8787 e 8790) e nome da tarefa estão fixos no código.
- Nada demorado na thread da interface: rede e processos vão para o `ThreadPool`, senão os cliques travam.

Decisões que vieram de problemas reais:

- A primeira bandeja, em PowerShell, não respondia aos cliques; por isso é um `.exe` em C#.
- O atalho chama o `.exe` direto, sem passar por um script, porque ficava lento.
- As tarefas usam prioridade 4 (normal): o padrão do Agendador é abaixo do normal e deixava tudo lento.
- `WebClient.Proxy = null` evita a detecção automática de proxy, que atrasava o "Parar".

## Ícones

`deploy/gerar-icone.ps1` gera `deploy/icone.ico` (16, 32, 48 e 256 px) desenhando por código o mesmo desenho de `public/favicon.svg`. Mudou o SVG? Ajuste também as formas e cores no script, rode-o e depois o `instalar.ps1`:

```powershell
powershell -ExecutionPolicy Bypass -File deploy/gerar-icone.ps1
```

## Desinstalar

Não há script. No PowerShell:

```powershell
Stop-ScheduledTask -TaskName 'LGTV Controller','LGTV Tray'
```

```powershell
Unregister-ScheduledTask -TaskName 'LGTV Controller','LGTV Tray' -Confirm:$false
```

```powershell
Stop-Process -Name LGTV-Tray -ErrorAction SilentlyContinue
```

```powershell
Remove-Item "$([Environment]::GetFolderPath('Programs'))\Controle LG.lnk"
```

Isso não apaga o projeto nem o `config.json`. Se o servidor continuar respondendo, pare-o pelo painel antes de desregistrar a tarefa.
