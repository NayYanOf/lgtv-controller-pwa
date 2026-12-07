# Guia para quem vai alterar o projeto (pessoas e agentes de IA)

Controle remoto web para TVs LG webOS: servidor Node.js + PWA. Leia [docs/ARQUITETURA.md](docs/ARQUITETURA.md) antes de mexer; o [README](README.md) explica o uso.

## Regras

- Trabalhe na branch `dev`; PRs apontam para `dev`.
- O repositório é **público**. Nunca versione `config.json`, chave de pareamento, PINs, tokens, domínio, IPs reais ou dados pessoais. Confira o diff antes do commit.
- Sem build, framework ou dependência nova sem necessidade real. Hoje a única é `lgtv2`.
- Código e interface em português; comentários do código sem acentos. Siga o estilo do arquivo.
- Não enfraqueça a autenticação, o bloqueio de tentativas nem o isolamento do painel (só `127.0.0.1`). O túnel aponta apenas para a porta do app.
- Se existir uma instalação em uso na máquina (tarefa `LGTV Controller`, portas 8787 e 8790), teste em outras portas e com outro `CONFIG_PATH`.
- Mudou uma rota, o `config.json` ou o comportamento? Atualize `docs/ARQUITETURA.md` e o README.

## Rodar sem uma TV

Requer Node.js (testado com a versão 22). Depois de `npm install`, abra dois terminais (PowerShell).

Terminal 1, TV simulada:

```powershell
node test/mock-tv.js
```

Terminal 2, servidor isolado:

```powershell
$env:TV_IP='127.0.0.1'; $env:PIN='12345678'; $env:PORT='8795'; $env:ADMIN_PORT='0'; $env:CONFIG_PATH="$env:TEMP\lgtv-dev.json"; node server.js
```

Abra `http://localhost:8795` e use o PIN `12345678`. O estado da TV simulada aparece em `http://127.0.0.1:3099/`.

- Porta 3000 ocupada: antes dos comandos, defina `$env:MOCK_IP='127.0.0.2'` no terminal 1 e use `TV_IP='127.0.0.2'` no terminal 2.
- Nesse caso, se o outro programa escuta em todas as interfaces, o servidor acha que a TV nunca desliga (a porta 3000 continua respondendo). Para testar ligar e desligar, libere a porta 3000.
- O usuário da variável `PIN` existe só em memória: os atalhos dele somem ao reiniciar. Para testar persistência ou várias pessoas, rode sem `PIN`, com `ADMIN_PORT=8796`, e cadastre no painel.
- Para testar ligar (Wake-on-LAN) com a simulada, grave o MAC dela pela API (a interface não tem esse campo e a detecção não funciona em loopback). O `id` é o mesmo valor de `TV_IP`:
  `Invoke-RestMethod -Method Post http://localhost:8795/api/tvs/edit -Headers @{'x-pin'='12345678'} -ContentType 'application/json' -Body '{"id":"127.0.0.1","mac":"00:11:22:33:44:55"}'`
- Não há testes automatizados. Verifique a mudança pela API ou pela interface; `node --check <arquivo>` pega erro de sintaxe.

## Receitas

**Nova rota:** acrescente `'MÉTODO /api/nome': async (b, q, c) => ...` no objeto `routes` de `server.js`. A autenticação já é aplicada. `b` é o corpo, `q` os parâmetros da URL e `c` o contexto (`c.user`, `c.tvId`, `c.t`, `c.L`). Comandos para a TV usam `request(c.L, 'ssap://...', payload)`; botões usam `pressButton(c.L, 'NOME')`. Erro para o usuário: `throw new Error('mensagem')`. Valide e limite toda entrada. Se alterar `store`, chame `persist()`. Se a TV simulada não conhecer o `ssap://`, acrescente o caso em `test/mock-tv.js`.

**Novo botão:** em `public/index.html`, um `<button data-api="/api/..." data-body='{...}'>` já funciona (`data-repeat` repete ao segurar). Ícones são `<symbol id="i-nome">` no próprio HTML.

**Janelas no cliente:** use os utilitários de `app.js`: `openSheet(titulo)`, `dialog(...)`, `h(tag, attrs, ...filhos)`, `act(rota, corpo)` (mostra o erro) e `api(rota, corpo)` (lança o erro). Nunca insira texto vindo da TV ou do usuário com `innerHTML`.

**Novo comando de voz:** edite `voice.js` e, se criar um `type` novo, trate-o no `switch` de `POST /api/voice`. A ordem das regras importa ("desligar" vem antes de "ligar").

```powershell
node -e "console.log(require('./voice').parseCommand('aumentar volume 5'))"
```

**Estado por pessoa:** guarde em `user`, não no `Link` nem no `store`, para uma pessoa não interferir nas outras.

## Quando reiniciar

| Alterou | Para valer |
| --- | --- |
| `public/` | Recarregue a página |
| `server.js`, `admin.js`, `voice.js`, `admin/index.html` | Reinicie o servidor |
| `deploy/tray.cs`, `deploy/instalar.ps1` | Rode `deploy/instalar.ps1` de novo (leia antes [docs/WINDOWS.md](docs/WINDOWS.md)) |

## Pendências

- Cloudflare Access na frente do domínio, como segunda camada antes do app.
