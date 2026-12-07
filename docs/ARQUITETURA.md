# Arquitetura

## Visão geral

```
 celular (PWA)  --HTTP(S) + cabeçalho x-pin-->  servidor Node (PC de casa)  --SSAP (WebSocket :3000)-->  TV LG webOS
                                                        |                    --Wake-on-LAN (UDP)------->
 navegador do PC --127.0.0.1:8790 + token------>  painel de PINs
```

Um único processo Node (`node server.js`) serve a PWA, a API e o painel. Não há banco de dados (o estado persistente é o `config.json`), build nem framework. A única dependência é `lgtv2` (cliente SSAP).

O servidor precisa estar na mesma rede da TV. Para acesso de fora, um Cloudflare Tunnel publica a porta do app com HTTPS.

## Arquivos

| Caminho | Papel |
| --- | --- |
| `server.js` | Config, PINs, conexões com as TVs, ligar/desligar, Wake-on-LAN, descoberta, API e arquivos estáticos |
| `admin.js` + `admin/index.html` | Painel local de PINs (porta separada, só loopback) |
| `voice.js` | `parseCommand(texto)`: frases em português viram uma ação. Função pura, não fala com a TV |
| `public/` | PWA em HTML, CSS e JS sem build. `app.js` é todo o cliente; `sw.js` só torna o app instalável (sem cache) |
| `deploy/` | Windows: tarefas agendadas, ícone de bandeja (`tray.cs`), atalho do menu Iniciar, ícones |
| `test/mock-tv.js` | TV simulada para desenvolver sem TV real |

`server.js` é dividido por comentários `// ---- seção`, nesta ordem: config, acesso por PIN, conexão com a TV, o que a TV exibe, ligar/desligar, Wake-on-LAN, descoberta (SSDP), rotas, servidor HTTP e vigia.

## Pessoas, TVs e conexões

- **TVs são compartilhadas** (lista, nome, IP, MAC, chave de pareamento).
- **Cada pessoa tem a sua TV ativa** (`user.active`) e os seus atalhos por TV (`user.shortcuts[idDaTV]`).
- Existe uma conexão (`Link`) por TV em uso, no mapa `links`. Duas pessoas na mesma TV dividem a conexão. `gcLinks()` fecha as que ninguém usa.
- Cada requisição recebe um contexto `c = ctxOf(user)`: `c.user`, `c.tvId`, `c.t` (registro da TV) e `c.L` (conexão, criada sob demanda).

Um `Link` guarda `tv` (cliente lgtv2), `state` (`connected`, `pairing`, `error`), `pointerSock` (botões do controle), `nowOn` (volume, mudo, app, canal, por assinatura SSAP), `appIcons`, `transition` (`on`/`off` enquanto a TV muda de estado) e `notice` (aviso para quem pediu a ação).

### Ligar e desligar

`powerOff` envia `system/turnOff` e confere se a TV parou de responder na porta 3000. `powerOn` envia o pacote Wake-on-LAN e tenta reconectar por cerca de 40 s. `L.transition` é marcado **antes de qualquer `await`**, para cliques simultâneos não dispararem o comando duas vezes. Um vigia (a cada 8 s) corrige conexões presas e detecta a TV ligada ou desligada pelo controle físico.

## Atualização no cliente

Não há WebSocket entre o celular e o servidor: `app.js` consulta `GET /api/status` a cada 2 s (mais rápido durante ligar/desligar). O PIN fica no `localStorage` do aparelho.

## Autenticação e segurança

- Toda rota `/api/*` exige o cabeçalho `x-pin`. Arquivos de `public/` são públicos.
- O disco guarda só hashes `scrypt` com sal. PINs novos têm 8 dígitos.
- PIN já validado entra num cache em memória (HMAC), para não refazer o `scrypt` a cada clique. Revogar ou trocar PIN limpa o cache.
- 5 erros bloqueiam o IP por 1 minuto (429). Há também um teto global de 40 verificações erradas por minuto.
- `TRUST_PROXY=1`: o servidor escuta só em `127.0.0.1` e aceita `CF-Connecting-IP` apenas de conexões loopback.
- Painel: só `127.0.0.1`, confere `Host` e `Origin`, e exige um token novo a cada inicialização.
- `/api/icon` só busca URL cujo host é o IP da TV (evita SSRF).
- Qualquer pessoa com PIN pode adicionar, editar e remover TVs: não há papéis.

## API

Corpo e resposta em JSON. Erros: `400 { error }`, `401 { error, auth: true }` (PIN inválido), `429` (bloqueio). Cada rota age sobre a TV ativa de quem chama.

| Rota | Corpo / parâmetro | O que faz |
| --- | --- | --- |
| `GET /api/status` | | Estado da TV ativa: conexão, transição, aviso e `live` (volume, mudo, app, canal) |
| `GET /api/tvs` | | Lista as TVs salvas |
| `POST /api/config` | `{ ip, mac?, uuid?, name? }` | Adiciona (ou reaproveita) uma TV e a torna ativa |
| `POST /api/tvs/rename` | `{ id, name }` | Renomeia |
| `POST /api/tvs/edit` | `{ id, name?, ip?, mac? }` | Edita |
| `POST /api/tvs/connect` | `{ id }` | Troca a TV ativa da pessoa e reconecta |
| `POST /api/tvs/remove` | `{ id }` | Remove a TV e os atalhos dela |
| `POST /api/detect-mac` | | Descobre o MAC pela tabela ARP |
| `POST /api/discover` | | Procura TVs LG na rede (SSDP) |
| `POST /api/reconnect` | | Abre uma conexão nova |
| `POST /api/power/toggle`, `/on`, `/off` | | Liga ou desliga |
| `POST /api/key` | `{ name }` | Botão: `UP DOWN LEFT RIGHT ENTER BACK HOME EXIT MENU INFO PLAY PAUSE RED GREEN YELLOW BLUE` |
| `POST /api/volume` | `{ delta }` ou `{ set: 0..100 }` | Volume |
| `POST /api/mute` | | Alterna o mudo |
| `POST /api/channel` | `{ dir: "up" \| "down" }` | Canal |
| `GET /api/inputs` / `POST /api/input` | `{ id }` | Lista e troca entradas |
| `POST /api/text` | `{ text }` ou `{ action: "delete" \| "enter", count? }` | Digita no campo aberto na TV |
| `POST /api/voice` | `{ text }` | Comando em português (`voice.js`) |
| `GET /api/apps` | | Apps instalados |
| `GET /api/icon?id=` | | Ícone de um app (binário) |
| `POST /api/launch` | `{ id }` | Abre um app |
| `GET /api/shortcuts` | | Atalhos da pessoa na TV ativa |
| `POST /api/shortcuts/add` / `remove` | `{ id, title }` / `{ id }` | Edita atalhos (máximo 40 por TV) |
| `GET /api/shortcuts/others` | | Atalhos da pessoa em outras TVs |
| `POST /api/shortcuts/copy` | `{ from: idDaTV }` | Copia para a TV ativa, sem duplicar |

API do painel (`127.0.0.1:8790`, cabeçalho `x-admin-token`): `GET /api/users`; `POST /api/users` (criar), `/api/users/reset`, `/rename`, `/remove`, `/api/settings` (`{ maxUsers }`, 1 a 50), `/api/unlock`, `/api/stop`.

## `config.json`

Fica fora do git (`CONFIG_PATH` muda o local). Contém segredos: chave de pareamento e hashes de PIN.

```json
{
  "active": "id-da-tv-padrao",
  "maxUsers": 5,
  "tvs": [
    { "id": "...", "uuid": "...", "ip": "192.168.0.10", "mac": "aa:bb:cc:dd:ee:ff",
      "clientKey": "(segredo)", "name": "Sala", "named": true }
  ],
  "users": [
    { "id": "...", "name": "Principal", "pinHash": "scrypt$sal$hash",
      "createdAt": 0, "lastSeen": 0, "active": "id-da-tv",
      "shortcuts": { "id-da-tv": [ { "id": "netflix", "title": "Netflix" } ] } }
  ]
}
```

A gravação é atômica (arquivo temporário e troca) e a versão anterior fica em `config.json.bak`. Se o arquivo existir e estiver ilegível, o servidor usa o `.bak`; se os dois falharem, ele para sem sobrescrever. Formatos antigos são migrados na inicialização.

## Execução no Windows

`deploy/instalar.ps1` cria as tarefas agendadas `LGTV Controller` (roda `servidor.ps1`, com `TRUST_PROXY=1`) e `LGTV Tray` (compila `tray.cs` com o compilador do Windows PowerShell, que só aceita C# 5), além do atalho "Controle LG" no menu Iniciar. Log do servidor: `%LOCALAPPDATA%\lgtv-controller\server.log`. A bandeja usa as portas padrão (8787 e 8790) e o nome da tarefa fixos no código. Detalhes em [WINDOWS.md](WINDOWS.md).
