# lgtv-controller-pwa

Controle remoto web (PWA) para TVs LG webOS. Um pequeno servidor Node.js roda num PC da mesma rede Wi-Fi e serve um app instalável no celular (Android e iPhone) que controla a TV via protocolo SSAP.

Comando por texto/voz: no campo "Comando" digite ou dite (microfone do teclado do celular) frases como `volume 20`, `aumentar volume 5`, `mudo`, `entrada HDMI 1`, `próximo canal`, `voltar`, `ligar`, `desligar`.

Digitar na TV: no mesmo campo, troque o modo para "Digitar na TV" e envie texto para o campo de texto aberto na TV (busca, login), com botões Apagar e Enter.

Atalhos de apps: no cartão "Apps", use "+ Adicionar" para escolher apps instalados na TV (YouTube, Netflix etc.) e "Editar" para remover. Os atalhos ficam salvos por TV. Cada pessoa tem a sua TV ativa e os seus atalhos (por TV): trocar de TV ou editar atalhos de uma pessoa não muda nada para as outras. A lista de TVs (nomes, IPs, pareamento) é compartilhada.

Pausar/reproduzir: segure o botão OK por meio segundo. Um anel se completa, o OK vira o ícone de pausa ou play e o comando é enviado; um toque curto continua sendo OK. Também funciona no campo Comando ("pausar", "play").

Estado ao vivo: o volume aparece sob "Vol", o canal sob "Ch" (0 quando não há canal) e o ícone de mudo mostra o estado atual. Tocar no nome da TV no topo abre "Na TV agora" (app em exibição, volume e canal). Os atalhos de apps mostram o ícone do app (o nome aparece enquanto a imagem carrega).

Funções: setas, OK, Voltar, Home, Menu, Sair; volume (repete ao segurar) e mudo; canal +/-; troca de entrada; ligar (Wake-on-LAN) e desligar.

## Uso

```
npm install
npm start
```

1. O terminal mostra o endereço (ex.: `http://<ip-do-pc>:8787`) e, na primeira execução, o PIN do usuário **Principal** (8 dígitos, mostrado **uma única vez**; o `config.json` guarda só hashes scrypt, nunca o PIN). Abra o endereço no celular, na mesma rede Wi-Fi, e digite o PIN. Para outras pessoas, cadastre PINs no painel local (abaixo). Para trocar o PIN do Principal: `node server.js --new-pin`.
2. Em **Config**, informe o IP da TV (e use "detectar MAC" para o Wake-on-LAN).
3. A TV exibirá um pedido de pareamento: aceite com o controle da TV. A chave é salva em `config.json` (fora do git).
4. Para ligar a TV pelo app, ative na TV a opção de ligar pela rede (Wake-on-LAN / "Ligar via Wi-Fi/LAN").
5. Opcional: "Adicionar à tela inicial" para instalar o PWA.

Variáveis: `PORT` (padrão 8787), `TV_IP`, `PIN` (acesso extra só em memória; nada é gravado), `CONFIG_PATH` (onde fica o `config.json`), `HOST` (interface de escuta), `TRUST_PROXY=1` (atrás do túnel; veja Deploy), `ADMIN_PORT` (painel de PINs, padrão 8790; `0` desliga).

## PIN por pessoa (painel local)

Cada familiar tem nome e PIN próprios (8 dígitos). O cadastro é feito num painel que **só abre neste computador**: `http://127.0.0.1:8790` (porta separada, escuta apenas em loopback, não passa pelo túnel nem pela rede). Lá você adiciona, renomeia, gera novo PIN, remove (revoga na hora), define o **limite de usuários** (padrão 5) e libera bloqueios. O PIN novo aparece uma única vez. O painel exige um token por inicialização e confere o Host/Origin, para que páginas abertas no navegador não consigam usá-lo.

## Deploy com domínio (servidor em casa + Cloudflare Tunnel)

O servidor precisa ficar na mesma rede da TV (SSAP, Wake-on-LAN), então roda num computador de casa sempre ligado e o túnel o publica com HTTPS, sem abrir porta no roteador.

1. Rode o servidor com `TRUST_PROXY=1` (ele passa a escutar só em `127.0.0.1` e usa o IP real do visitante, vindo do `CF-Connecting-IP`, para o bloqueio de tentativas). Guarde o config fora do repositório: `CONFIG_PATH=C:\dados\lgtv\config.json`.
2. Instale o `cloudflared`, crie um túnel apontando seu domínio (ex.: `tv.seudominio.com`) para `http://127.0.0.1:8787` e rode-o como serviço do Windows.
3. Mantenha o servidor como serviço (reinicia sozinho), por exemplo com NSSM ou o Agendador de Tarefas.
4. Faça backup do `config.json` e do `config.json.bak` (contêm a chave de pareamento da TV e os hashes dos PINs).
5. Não aponte o túnel para a porta do painel (8790).

Atalho "Controle LG" no menu Iniciar (liga o servidor, mostra o ícone na bandeja e abre o painel); o ícone da bandeja abre o painel e liga/para o servidor. Instalação: `powershell -ExecutionPolicy Bypass -File deploy/instalar.ps1`.

Pendente para o futuro: **Cloudflare Access** na frente do domínio (login por e-mail dos familiares, gratuito) como segunda camada antes mesmo de a página do app abrir. Ainda não está ativo.

Atalhos são por pessoa e por TV; ao adicionar atalhos numa TV, a janela "Apps da TV" oferece **reaproveitar os atalhos de outra TV** da mesma pessoa (copia sem duplicar, limite de 40).

## Aviso de segurança

O acesso à API exige o PIN de uma pessoa cadastrada (8 dígitos para os novos; 5 erros bloqueiam o aparelho por 1 minuto, e há um limite global de verificações erradas por minuto). Sem o túnel a conexão é HTTP sem criptografia: use apenas em rede local confiável e não exponha a porta à internet. Para acesso de fora use o túnel (HTTPS).

## Status

Testado sem a TV real: endpoints, PIN e bloqueio por tentativas, validação de IP, bloqueio de path traversal. Ainda não testado com a TV: pareamento, botões, volume, entradas, desligar e ligar.
