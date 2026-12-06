# lgtv-controller-pwa

Controle remoto web (PWA) para TVs LG webOS. Um pequeno servidor Node.js roda num PC da mesma rede Wi-Fi e serve um app instalável no celular (Android e iPhone) que controla a TV via protocolo SSAP.

Comando por texto/voz: no campo "Comando" digite ou dite (microfone do teclado do celular) frases como `volume 20`, `aumentar volume 5`, `mudo`, `entrada HDMI 1`, `próximo canal`, `voltar`, `ligar`, `desligar`.

Digitar na TV: no mesmo campo, troque o modo para "Digitar na TV" e envie texto para o campo de texto aberto na TV (busca, login), com botões Apagar e Enter.

Atalhos de apps: no cartão "Apps", use "+ Adicionar" para escolher apps instalados na TV (YouTube, Netflix etc.) e "Editar" para remover. Os atalhos ficam salvos por TV.

Pausar/reproduzir: segure o botão OK por meio segundo. Um anel se completa, o OK vira o ícone de pausa ou play e o comando é enviado; um toque curto continua sendo OK. Também funciona no campo Comando ("pausar", "play").

Estado ao vivo: o volume aparece sob "Vol", o canal sob "Ch" (0 quando não há canal) e o ícone de mudo mostra o estado atual. Tocar no nome da TV no topo abre "Na TV agora" (app em exibição, volume e canal). Os atalhos de apps mostram o ícone do app (o nome aparece enquanto a imagem carrega).

Funções: setas, OK, Voltar, Home, Menu, Sair; volume (repete ao segurar) e mudo; canal +/-; troca de entrada; ligar (Wake-on-LAN) e desligar.

## Uso

```
npm install
npm start
```

1. O terminal mostra o endereço (ex.: `http://<ip-do-pc>:8787`) e o **PIN de acesso** (gerado na primeira execução e salvo em `config.json`). Abra o endereço no celular, na mesma rede Wi-Fi, e digite o PIN quando pedido.
2. Em **Config**, informe o IP da TV (e use "detectar MAC" para o Wake-on-LAN).
3. A TV exibirá um pedido de pareamento: aceite com o controle da TV. A chave é salva em `config.json` (fora do git).
4. Para ligar a TV pelo app, ative na TV a opção de ligar pela rede (Wake-on-LAN / "Ligar via Wi-Fi/LAN").
5. Opcional: "Adicionar à tela inicial" para instalar o PWA.

Variáveis: `PORT` (padrão 8787), `TV_IP`, `PIN` (define o PIN em vez do gerado).

## Aviso de segurança

O acesso à API exige um PIN de 6 dígitos (5 erros bloqueiam o aparelho por 1 minuto). Ainda assim a conexão é HTTP sem criptografia: use apenas em rede local confiável e não exponha a porta à internet.

## Status

Testado sem a TV real: endpoints, PIN e bloqueio por tentativas, validação de IP, bloqueio de path traversal. Ainda não testado com a TV: pareamento, botões, volume, entradas, desligar e ligar.
