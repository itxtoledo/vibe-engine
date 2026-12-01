# chess-p2p

Xadrez para dois jogadores, **peer-to-peer, sem servidor**, feito com a vibe-engine e o pacote opcional [`@vibe-engine/p2p`](../../../packages/p2p). Este é um exemplo **executável** (ao contrário dos outros em `examples/`): roda, tem testes headless e dá para jogar entre dois navegadores.

```sh
pnpm dev    # vibe dev: sem servidor; abra em duas abas ou dois navegadores
pnpm test   # regras (perft) e a partida por rede emulada, sem browser
pnpm build  # só o site estático (dist/): sem servidor para hospedar
```

Numa aba: **criar sala**, com senha e/ou **sala pública** (aparece na lista de salas abertas de todo mundo). A URL passa a ter `#sala=HK4M7TRW`, e há botões de **compartilhar link** e **QR code** (para abrir no celular, em endereço alcançável pela rede dele: `vibe dev --host`). Quem abre o link entra direto; também dá para digitar o código ou clicar na sala na lista. Clique na peça e na casa de destino. `1`–`4`: promoção (dama, torre, bispo, cavalo). `F`: desistir. `N`: revanche com as cores trocadas. `F3`: painel de rede.

## Como funciona

Quase tudo que é rede vem da engine; o exemplo só tem o jogo:

- **`vibe.config.ts`:** `net: { transport: 'p2p', p2p: { app } }`. O `vibe dev`/`vibe build` geram a tela inicial (criar sala, entrar, lista de salas), a conexão por WebRTC (atyha), o link, o QR code e a reconexão. Quem cria a sala roda o servidor na própria aba. O `app` é longo e aleatório de propósito (separa as salas deste jogo das de qualquer outro programa); quem copiar o exemplo deve gerar o seu.
- **Sala e lobby:** `src/rooms/chess.room.ts` (duas vagas) e um lobby de uma linha (`src/scenes/lobby.scene.ts`) que pede a sala `chess-1` com `NetJoinRoom`, os mesmos eventos de qualquer jogo da engine.
- **O servidor decide:** o input é um número (`move`, ver `encodeMove`); o sistema `chess.rules` só aplica o lance se for do jogador da vez e legal. Lance ilegal ou fora da vez é ignorado e o snapshot do host desfaz a previsão do cliente.
- **Estado e visual separados:** só o componente `Game` (FEN, vagas, status) é estado de rede. Casas, peças, seleção e HUD são entidades locais (`net: 'local'`), reescritas a cada tick pelo `chess.view`.
- **Quem sai:** o HUD avisa na hora quando o oponente cai (`NetPlayerAway`) e quando a vaga é liberada; quem chega sem token fica com a vaga de quem caiu (o P2P liga `yieldAwaySeats`).
- **Regras** (`src/rules/chess.ts`): TypeScript puro; roque, en passant, promoção, xeque-mate, afogamento, 50 lances, material insuficiente e tripla repetição, validadas por perft (`perft(4)` da posição inicial = 197281).
- **Clique no tabuleiro** (`src/main.client.ts`): a engine ainda não tem uma ação "posição do ponteiro", então esse arquivo converte o clique na casa e manda o input `move`. É o único código de navegador do exemplo.

## Estrutura

```text
vibe.config.ts                  net p2p + o id do jogo
index.html, src/main.client.ts  a entrada gerada + o clique no tabuleiro
src/rooms/chess.room.ts         a sala (2 vagas)
src/scenes/{lobby,chess}.scene.ts
src/rules/chess.ts              regras puras
src/components/                 Game (rede), Selection/SquareView/PieceView (locais)
src/systems/                    rules (lance, desistência, revanche), view (tabuleiro e HUD), lobby
src/listeners/                  seats (quem é brancas/pretas, quem caiu), lobby
tests/chess.test.ts
```

Limites: duas vagas, sem relógio nem espectadores. Os do P2P (host é o servidor, só canal confiável, TURN em NAT simétrico) estão em `docs/03-architecture/multiplayer-netcode.md`.
