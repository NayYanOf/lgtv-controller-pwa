# lgtv-controller-pwa

Controle remoto web (PWA) para TVs LG webOS. Um pequeno servidor Node.js roda num PC da mesma rede da TV e serve um app instalável no celular (Android e iPhone) que controla a TV via protocolo SSAP.

Documentação: [arquitetura, API e `config.json`](docs/ARQUITETURA.md) · [como alterar e testar sem TV](AGENTS.md)

## Funções

- **Controle:** setas, OK, Voltar, Home, Menu; volume (repete ao segurar), mudo, canal +/-, troca de entrada; ligar (Wake-on-LAN) e desligar.
- **Pausar/reproduzir:** segure o OK por meio segundo; um toque curto continua sendo OK.
- **Comando** (ícone de terminal): digite ou dite pelo microfone do teclado frases como `volume 20`, `aumentar volume 5`, `mudo`, `entrada HDMI 1`, `próximo canal`, `voltar`, `pausar`, `ligar`, `desligar`.
- **Digitar na TV** (ícone de busca): envia texto para o campo aberto na TV, com Apagar e Enter. Apps com teclado próprio (YouTube, Netflix) não aceitam.
- **Atalhos:** "Adicionar" escolhe apps instalados na TV; "Editar" remove. Numa TV nova, dá para reaproveitar os atalhos que você salvou em outra.
- **Estado ao vivo:** volume, canal e mudo aparecem nos botões. Tocar no nome da TV abre "Na TV agora" (app em exibição, canal e "Trocar de TV").
- **Várias pessoas e TVs:** a lista de TVs é compartilhada; cada pessoa tem o seu PIN, a sua TV ativa e os seus atalhos. Para trocar de TV, abra as conexões e toque em **Reconectar** na TV desejada.

## Instalar e usar

Requer Node.js (testado com a versão 22).

```
npm install
npm start
```

1. O terminal mostra o endereço (ex.: `http://<ip-do-pc>:8787`) e, na primeira execução, o PIN do usuário **Principal** (8 dígitos, mostrado **uma única vez**). Para trocar: `node server.js --new-pin`.
2. Abra o endereço no celular, na mesma rede Wi-Fi, e digite o PIN.
3. Em **Configurações**, procure a TV na rede ou informe o IP.
4. Aceite na TV o pedido de pareamento.
5. Para ligar a TV pelo app, ative nela a opção de ligar pela rede (Wake-on-LAN / "Ligar via Wi-Fi/LAN"). O MAC é detectado sozinho quando a TV conecta. Vale reservar o IP da TV no roteador.
6. Opcional: "Adicionar à tela inicial" para instalar o PWA.

### Variáveis de ambiente

| Variável | Padrão | Uso |
| --- | --- | --- |
| `PORT` | 8787 | Porta do app |
| `HOST` | `0.0.0.0` (`127.0.0.1` com `TRUST_PROXY`) | Interface de escuta |
| `TRUST_PROXY` | desligado | `1` quando atrás do túnel |
| `CONFIG_PATH` | `./config.json` | Onde ficam TVs, PINs (hash) e atalhos |
| `ADMIN_PORT` | 8790 | Porta do painel de PINs; `0` desliga |
| `TV_IP` | | Adiciona uma TV na inicialização |
| `PIN` | | Acesso extra, só em memória |

## PIN por pessoa (painel local)

O cadastro é feito num painel que **só abre no próprio computador**: `http://127.0.0.1:8790`. Lá você adiciona, renomeia, gera novo PIN, remove (revoga na hora), define o limite de usuários (padrão 5), libera bloqueios e para o servidor. O PIN novo aparece uma única vez.

## Acesso por domínio (servidor em casa + Cloudflare Tunnel)

O servidor precisa ficar na mesma rede da TV, então roda num computador de casa e o túnel o publica com HTTPS, sem abrir porta no roteador.

1. Rode o servidor com `TRUST_PROXY=1` (a instalação no Windows abaixo já faz isso).
2. Instale o `cloudflared`, crie um túnel apontando seu domínio para `http://127.0.0.1:8787` e rode-o como serviço.
3. **Não** aponte o túnel para a porta do painel (8790).
4. Faça backup do `config.json` (contém a chave de pareamento e os hashes dos PINs).

## Iniciar junto com o Windows

```powershell
powershell -ExecutionPolicy Bypass -File deploy/instalar.ps1
```

Cria as tarefas que ligam o servidor e o ícone da bandeja ao entrar no Windows, e o atalho "Controle LG" no menu Iniciar. O ícone da bandeja abre o painel e liga ou para o servidor. Essa instalação escuta só em `127.0.0.1` (pensada para o túnel); para acessar pela rede local sem túnel, use `npm start`. Detalhes, manutenção e desinstalação: [docs/WINDOWS.md](docs/WINDOWS.md).

## Segurança

O acesso à API exige o PIN de uma pessoa cadastrada; 5 erros bloqueiam o aparelho por 1 minuto e há um limite global de tentativas erradas. Sem o túnel, a conexão é HTTP sem criptografia: use só em rede local confiável e não exponha a porta à internet. Quem tem um PIN pode controlar e editar todas as TVs cadastradas.

## Estado do projeto

Em uso com TV LG webOS. Não há testes automatizados; para desenvolver sem TV há uma simulada em `test/mock-tv.js`.

Planejado: Cloudflare Access na frente do domínio (login por e-mail dos familiares) como segunda camada. Ainda não está ativo.
