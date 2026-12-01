# tictactoe-p2p

Jogo da velha para dois jogadores, **peer-to-peer, sem servidor**, feito com a vibe-engine e o pacote opcional [`@vibe-engine/p2p`](../../../packages/p2p). É o menor jogo multiplayer executável do repositório: serve de ponto de partida para quem quer um jogo por turnos entre amigos sem hospedar nada.

```sh
pnpm dev    # vibe dev: sem servidor; abra em duas abas ou dois navegadores
pnpm test   # regras e a partida por rede emulada, sem browser
pnpm build  # só o site estático (dist/): sem servidor para hospedar
```

Numa aba: **criar sala** (com senha e/ou **sala pública**, que aparece na lista de salas abertas). A URL passa a ter `#sala=HK4M7TRW`, e há botões de **compartilhar link** e **QR code**. Quem abre o link entra direto; também dá para digitar o código ou clicar na sala da lista. Clique numa casa para jogar; o X começa. No fim, clicar no tabuleiro (ou `N`) pede a revanche, com as marcas trocadas. `F3`: painel de rede.

## Como funciona

- **`vibe.config.ts`:** `net: { transport: 'p2p', p2p: { app } }`. O `vibe dev`/`vibe build` geram a tela inicial, a conexão por WebRTC (atyha), o link, o QR code e a reconexão. Quem cria a sala roda o servidor na própria aba. O `app` é longo e aleatório de propósito; quem copiar o exemplo deve gerar o seu.
- **Sala e lobby:** `src/rooms/ttt.room.ts` (2 vagas) e um lobby de uma linha que pede a sala `ttt-1` com `NetJoinRoom`, os mesmos eventos de qualquer jogo da engine.
- **O host decide:** o input é um número (`move`: 1 a 9 = casa, 10 = revanche); `ttt.rules` só aplica a jogada se for do jogador da vez e legal. Jogada inválida é ignorada e o snapshot do host desfaz a previsão do cliente.
- **Estado e visual separados:** só o componente `Game` (tabuleiro, vagas, status) é estado de rede. As 9 casas e o HUD são entidades locais (`net: 'local'`), reescritas a cada tick por `ttt.view`.
- **Clique no tabuleiro** (`src/main.client.ts`): a engine ainda não tem uma ação "posição do ponteiro", então esse arquivo converte o clique na casa e manda o input `move`. É o único código de navegador do exemplo.

## Estrutura

```text
vibe.config.ts                  net p2p + o id do jogo
index.html, src/main.client.ts  a entrada gerada + o clique no tabuleiro
src/rooms/ttt.room.ts           a sala (2 vagas)
src/scenes/{lobby,ttt}.scene.ts
src/rules/ttt.ts                regras puras (linhas, vez, jogada)
src/components/                 Game (rede), Cell (local)
src/systems/                    rules (jogada, revanche), view (tabuleiro e HUD), lobby
src/listeners/                  seats (quem é X/O, quem caiu), lobby
tests/ttt.test.ts
```

Os limites do P2P (o host é o servidor, só canal confiável, TURN em NAT simétrico) estão em `docs/03-architecture/multiplayer-netcode.md`.
