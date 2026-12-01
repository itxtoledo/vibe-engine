# RFC-004 — Multiplayer, Server Runtime & Netcode

**Visão confirmada:** multiplayer é capacidade nativa completa: server creation, rooms, matchmaking, lobby, state replication, prediction, reconciliation, interpolation, interest management, reconnection e testes. **Não** assumir que uma estratégia serve para jogos FPS, cartas, corrida, RPG e MMO. Colyseus é **candidato de adapter**, não API pública obrigatória.

## Camadas

1. **Game Transport:** inicialmente WebSocket para browsers, com interface para outras opções futuras (WebRTC/UDP conforme target).
2. **Room Lifecycle:** instance management, join/leave, ownership, auth admission token, capacity, reconnection, shutdown/draining.
3. **State Replication:** schemas tipados, snapshots/deltas, per-client visibility, tick IDs, baselines, serializers, bandwidth budgets.
4. **Netcode:** input buffer, client prediction, authoritative reconciliation, interpolation/extrapolation controlada, lag compensation, rollback apenas onde apropriado.
5. **Matchmaking:** filas, região, skill, parties, capacity allocator e version routing.
6. **Social:** players/friends/presence/chat/parties independentes da simulação.
7. **Fleet:** game server containers, várias rooms por processo quando viável, autoscaling e observability.
8. **Agent QA:** sessão multi-client, network emulator, divergence detector, perf metrics.

## Perfis por gênero

| Perfil | Exemplos | Particularidade |
|---|---|---|
| `realtime-authoritative` | FPS, arena, plataforma PvP | prediction/reconciliation e hitscan lag compensation específico |
| `realtime-casual` | co-op, party games | replication simples e interpolation |
| `turnbased` | cartas, xadrez | commands validados e estado por turno, sem prediction de física |
| `lockstep` | alguns RTS | inputs no tick + sim deterministic; exige validação forte |
| `persistent-world` | mundos RPG/MMO | AOI/zones/persistence/migration complexos; fora do MVP |

## Client prediction / reconciliation

- `InputCommand { seq, tick, move, actions }`; client registra, simula localmente e envia.
- Server valida bounds, rate-limits e sequência, simula um fixed tick autoritativo.
- Server emite `{ ackSeq, tick, authoritativeState }` e snapshots relevantes.
- Cliente substitui estado previsto pelo oficial, reaplica inputs posteriores ao `ackSeq`, suaviza correções visuais.
- Outros jogadores são interpolados entre snapshots recebidos; networking não deve teletransportar sem política de correção.
- Health, hits, score, inventory economic persistente e results são server-only-authoritative, nunca crédito concedido por cliente.

## Implementado (2026-11-30, #46 parte 1)

Pacote `@vibe-engine/net` (shared: sem DOM, sem Node), perfil `realtime-authoritative`:

- **Estado de rede no core:** `world.netState()` (frame, cena, estados, entidades com componentes, amostras de input atual/anterior, hit-stop, pausa) e `world.restoreNetState(state, { keepLiveInput })`. O RNG não viaja: é derivado de seed + tick + system. Resources ainda não entram. `world.inject(event, payload)` emite um evento de fora no começo do próximo tick. `world.input.sampled(player)` dá a amostra do tick.
- **Servidor:** `createNetServer(world, { snapshotEvery, maxPlayers, version })`. Recusa versão diferente (`version-mismatch`, com mensagem para recarregar) e sala cheia; injeta `NetPlayerJoined`/`NetPlayerLeft`; aplica input pelo tick do cliente (atrasado: o último valor vence e um botão apertado no meio vira `press`); o input passa pela validação do `defineInput` (valor fora da faixa é recortado). Snapshot completo com `ack` e `buffer` (ticks de input na fila).
- **Cliente:** `createNetClient(world, link, { version, targetBuffer })`. Predição de mundo inteiro: aplica o próprio input no mesmo tick, guarda o histórico, e a cada snapshot restaura e re-simula os ticks que o servidor ainda não viu. Jogadores remotos seguem o último input conhecido. Ajusta o adiantamento pelo `buffer` (avança 2 ou espera 1 tick).
- **Rede emulada:** `createLoopback(clock, { latencyMs, jitterMs, seed })` num relógio virtual, confiável e em ordem como WebSocket, com contagem de mensagens e bytes.
- **Testes headless:** 1 servidor + 2 clientes a 100 ms de RTT com jitter. Cobrem entrada e ids, predição no mesmo tick, convergência de hash com o servidor, `press` que não se perde, autoridade (estado editado no cliente é corrigido), versão recusada, saída que despawna e, com Rapier 2D, andar, pular e cair terminando a menos de 1 px do servidor.

**Parte 2 (browser):**
- **Transporte:** `connectWebSocket(url)` (WebSocket nativo, browser e Node) e `@vibe-engine/net/node` → `startGameServer(world, opts)` (`ws`, mensagens até 16 KiB, tick fixo com acumulador).
- **CLI:** `net: { port, url, snapshotEvery, maxPlayers }` no config. `vibe serve` sobe a sala com a versão = hash do config e de `src/` (código diferente é recusado). `vibe dev` roda o `vibe serve` como processo filho, reinicia junto com a página a cada mudança, e a entrada gerada conecta (com nova tentativa enquanto o servidor sobe) e troca o passo do loop por `client.tick()`.
- **Core:** `world.localPlayer` / `ctx.localPlayer` (o cliente vira `p1`, `p2`...). Componentes `net: 'local'` (câmera e UI) ficam fora do `netState` e o `restoreNetState` não mexe neles. O input do browser vai para o `localPlayer`; `pointer: { from: 'fighter-{local}' }`.
- **Reconciliação sem perder input:** o input ao vivo e os toques pendentes são guardados antes de re-simular e devolvidos depois. Antes, soltar o tiro no tick de um snapshot deixava atirando pra sempre, e um pulo podia sumir. Há teste de regressão.
- **Template `shooter-2d-pvp`:** arena com até 4 jogadores, testes de 1 servidor + 2 clientes. Verificado no Chrome com duas abas.

**Parte 3 (polimento):**
- **Correções suaves:** o cliente mede quanto cada entidade com `Transform2D`/`Transform3D` mudou na reconciliação e põe a diferença em `world.visualOffsets`. Os renderers somam isso ao desenho. O deslocamento some em ~0,3 s: desde a parte 8, o cliente de rede o diminui a cada tick (×0,88 desde a parte 10) e os renderers só interpolam entre ticks, então ele some igual sem tela. Correção maior que 48 px / 2 m é teletransporte (respawn) e não desliza. `client.stats.corrections` conta as correções.
- **Eventos dos outros jogadores:** o servidor manda, com cada snapshot, os eventos do intervalo (menos `physics.*` e `resource.op`). O cliente põe esses eventos no log com `world.addRemoteEvents`; systems não os leem.
- **`createEventFeed()` (core):** entrega cada evento uma vez, inclusive os que a rede trouxe para frames passados. O evento previsto e o confirmado pelo servidor casam: o tiro toca uma vez. Áudio, partículas e tremor do renderer usam o feed.
- **Testes:** o outro cliente ouve cada tiro remoto uma vez e o atirador não ouve em dobro; correção pequena desliza, grande teleporta. Verificado no browser: um cliente de teste atira, e a aba de outro jogador recebe os tiros e os sons pelo servidor.

**Lag compensation:** o cliente usa predição do mundo inteiro, e os outros jogadores aparecem extrapolados (no "presente" estimado), não interpolados no passado. Assim, o que você vê já fica perto do que o servidor tem, e projéteis simulados no servidor não precisam de rewind. Para tiro instantâneo e golpe corpo a corpo, ver a parte 8.

**Parte 4 (salas e lobby):**
- **`defineRoom(id, { scene, maxPlayers, rules, open, name })`** em `src/*.room.ts`, descoberto pela CLI. As regras usam o mesmo schema `t.*` e são validadas na criação: valor inválido é recusado com o campo (`rules-invalid`). A cena da sala recebe `params = { room: { id, type, name }, rules }`, igual no servidor e no cliente.
- **`createRoomHub`** (shared, testável com loopback): várias salas por processo, cada uma com o próprio World e `NetServer`.
  - Lobby: listar, entrar por id, entrar rápido (a sala com mais gente que ainda tem vaga; senão, cria uma) e criar com regras.
  - Sala cheia é recusada (`room-full`). Sala extra vazia fecha depois de `emptyTicks`; as `open` de cada tipo são fixas.
- **`startRoomServer`** (`@vibe-engine/net/node`) é o que o `vibe serve` usa. Projeto sem `*.room.ts` ganha uma sala `default` com entrada automática, como antes.
- **Lobby como código do jogo:** `createRoomClient` roda a cena de lobby local. O jogo pede por eventos (`NetListRooms`, `NetJoinRoom`) e recebe por eventos (`NetRoomsListed`, `NetJoined` com o id do jogador, `NetFailed` com o motivo). Ao entrar, abre a cena da sala com os params do servidor e vira `NetClient`.
- **Correções no `vibe dev`:** a entrada gerada é invalidada a cada mudança (antes, o browser ficava com a versão velha e o servidor reiniciado recusava com `version-mismatch`). O servidor do jogo só sobe depois da página, então porta ocupada não deixa servidor órfão.
- **Template `shooter-2d-pvp`:**
  - lobby com a lista de salas e presets ("clássica", "rápida" com gravidade baixa);
  - sala `arena` com `killLimit`, `respawnSeconds` e `lowGravity`;
  - fim de partida com vencedor e nova partida;
  - verificado no browser com duas abas: uma cria a sala, a outra entra pela lista.

**Parte 5 (reconexão e sair da sala):**
- **Token:** o `welcome` traz um token. Se a conexão cai, o jogador fica na sala por `reconnectGraceTicks` (padrão 10 s), com o input zerado, e o jogo recebe `NetPlayerAway`. Voltando com o token: mesmo id, mesmo estado, e `NetPlayerBack`. Depois do prazo, `NetPlayerLeft`. A vaga fica reservada durante a tolerância.
- **`createRoomClient({ reconnect, session, lobbyScene })`:**
  - reconecta sozinho (até 20 tentativas, a cada 500 ms) com `join { rejoin: { room, token } }`, sem reabrir a cena;
  - avisa o jogo com `NetConnection { status: 'reconnecting' | 'connected' | 'lost' }`;
  - a sessão (sala + token) fica no sessionStorage (entrada gerada), então um F5 volta para a mesma sala;
  - vaga expirada é recusada com `rejoin-expired` e o cliente volta ao lobby com o motivo, em vez de virar outro jogador.
- **Sair:** `NetLeaveRoom` (ou `client.leave()`) libera a vaga na hora (`NetPlayerLeft`, sem tolerância), devolve a conexão ao lobby no servidor e abre a cena de lobby no cliente (`localPlayer` volta a `'local'`).
- `dropConnection()` simula queda de rede (testes e agentes).
- **Template:** Esc sai da sala; a HUD mostra "reconectando...".
- **Verificado no browser:** queda e volta como p1, F5 volta à mesma sala, Esc vai ao lobby e a lista mostra a vaga livre.

**Parte 6 (banda):**
- **Snapshots por diferença** (`diffState`/`applyDelta`): o cliente confirma no input (`snap`) o último snapshot que tem inteiro. O servidor guarda ~2 s de snapshots e manda a diferença contra essa base.
  - O que viaja: entidades novas inteiras; nas que mudaram, só os campos de primeiro nível alterados; e as removidas, pelo id.
  - A ordem das entidades só vai quando não dá para deduzir.
  - A diferença é calculada uma vez por base e reaproveitada.
  - Sem base (perda, início): estado completo. Cliente sem a base pede o completo (`snap: -1`).
  - Os valores viajam exatos (sem quantizar): a reconciliação depende do mesmo estado dos dois lados.
- **Compressão do WebSocket** (`permessage-deflate`, a partir de 256 bytes) no servidor; os browsers negociam sozinhos.
- **Medido no shooter (2 jogadores correndo e atirando), por snapshot:**

  | | bytes |
  |---|---|
  | estado completo | 8.842 |
  | diferença | 1.267 |
  | diferença comprimida | 604 |

  Isso dá cerca de 12 KB/s por jogador a 20 snapshots/s. O mapa (Tilemap) não viaja depois do primeiro snapshot.
- **Testes:** ida e volta com 300 estados aleatórios; banda do template abaixo de 30% do completo (medido: 22%, contando input e eventos).

**Parte 7 (deploy):** `vibe build` gera o servidor em um arquivo, com cliente e WebSocket na mesma porta, Dockerfile e guia (ver `build-distribution.md`).

**Parte 8 (lag compensation para tiro instantâneo e corpo a corpo):**
- **O problema no nosso modelo:** o servidor já aplica o tiro no mesmo tick em que o cliente atirou. O erro vem da extrapolação: se o alvo mudou de direção nos últimos ~100 ms, a tela de quem atira o mostrou no lugar errado. O rewind clássico (voltar o servidor ao passado interpolado) não se aplica. Em vez dele, o servidor favorece quem atira, dentro de limites.
- **Consultas instantâneas** (`@vibe-engine/2d`: `raycast`, `overlap`; `@vibe-engine/3d`: `raycast3D`, `overlap3D`):
  - leem o ECS (`Transform*`, `Collider*`, `Tilemap`/`BlockGrid`), não o Rapier, então valem no meio de um system e iguais nos dois lados;
  - formas: círculo/esfera, caixa com rotação e cápsula exata; a parede vem do tilemap/grade por DDA;
  - `overlap` aceita arco/cone (`dir` + `angle`), e parede entre o centro e o alvo protege;
  - `ignore` e `filter` controlam quem conta; colliders `trigger` não contam.
- **`by: jogador`** liga a compensação. Sem rede, ou sem `by`, a consulta roda como está. O core só tem o gancho (`world.hitAuthority`, `resolveHits`), e o net pluga o cliente e o servidor.
- **No cliente:** a consulta do jogador local usa a posição da tela (simulação + `visualOffsets`). O cliente anota o que acertou, `{ entity, at }` por consulta e em ordem, e manda junto do input do tick (`hits`). Na re-simulação, a mesma consulta repete o que ele viu.
- **No servidor:**
  - guarda o caminho de cada entidade (posições por tick, `maxTicks`);
  - para cada consulta com `by`, pega o que o jogador disse ter acertado;
  - aceita a posição `at` se ela estiver a até `tolerance` do caminho real do alvo entre o snapshot que o jogador tinha (`snap`) e o tick do input;
  - refaz a mesma consulta com esses alvos nessas posições: mira, alcance e paredes continuam valendo do lado do servidor;
  - posição longe do caminho é recusada, e vale o que o servidor calcular. `stats.hitsAccepted`/`hitsRejected` contam as duas.
- **Entrada não confiável:** no máximo 16 consultas por tick e 32 alvos por consulta; números finitos. Lista malformada é ignorada.
- **Config:** `net.lagCompensation` no `vibe.config.ts` (`{ maxTicks?: 30, tolerance?: { px?: 32, m?: 1 } }`) ou `false` para desligar. Chega ao `createNetServer` pelo `vibe serve`, pelo `vibe dev` e pelo servidor do `vibe build`.
- **Limites conhecidos:**
  - o arco testa o ponto mais perto e o centro do alvo, não a forma inteira;
  - a tolerância é de posição, não de velocidade: quem trapaceia pode "acertar" um alvo que esteve a até 32 px da linha da mira nos últimos 0,5 s;
  - a rotação dos alvos vem do presente;
  - a consulta com `by` fora de um system, no cliente, conta como uma consulta do tick.
- **Testes:**
  - geometria 2D/3D;
  - rede com 160 ms de RTT: o alvo inverte a direção antes da linha; o acerto que o atirador viu vale; sem compensação, erra; acerto forjado é recusado;
  - template: rifle e faca acertam pelo servidor.
- **Template `shooter-2d-pvp`:** Q troca pistola (bala) ↔ rifle (instantâneo, 2 de dano, traço que esmaece); faca com K ou botão direito (arco curto, 2 de dano). Botão direito ligado a uma ação desliga o menu do browser.

**Parte 9 (cenário destrutível, #121):**
- **Delta de listas por folha:** quando um campo que é lista muda (os `tiles` das camadas de um `Tilemap`), o delta leva só as folhas diferentes, `deep: { Tilemap: [[['layers', 0, 'tiles', 5000], -1], ...] }`, se isso sair menor que a lista inteira; senão a lista vai inteira como antes. Antes, uma explosão mandava todas as camadas do mapa a cada snapshot até a confirmação.
  - medido no teste: 3 células num mapa de 12.000 tiles → menos de 400 bytes de delta (a lista inteira tem ~24 KB).
  - `applyDelta` copia o componente antes de escrever as folhas: a base guardada fica intacta e o estado continua exato.
- **Predição:** a explosão é um system como outro qualquer: o cliente prevê o buraco e a reconciliação restaura o estado do servidor. A física e o render comparam os tiles, então restaurar uma versão anterior também refaz só os chunks que mudaram.
- **Teste:** no template, o foguete de p1 abre o buraco no servidor, p2 cai nele, e os dois clientes acabam com o mesmo `Tilemap` do servidor.

**Parte 10 (jogo online liso e painel de rede):** medido com dois clientes headless no servidor da VPS (RTT 115 ms), 600 frames:
- **Adiantamento sem trancos:** o cliente ajustava o quanto roda à frente a cada snapshot fora da faixa, avançando 0 ou 2 ticks num frame. Com o jitter da internet, isso dava 32 de 600 frames com tranco (~3 por segundo). Agora olha ~1 s de snapshots:
  - muito atrás (entrada, pico) corrige de uma vez;
  - input chegando tarde de verdade (mínimo < 0) avança 1, no máximo a cada 0,5 s;
  - sobrando (mínimo acima de `targetBuffer + 1` por 1 s) volta 1.
  - Medido: 2 de 600 frames. `stats.adjustments` conta os ajustes.
  - **Correção depois do primeiro playtest (aba dormindo):** o painel F3 mostrou um cliente 120 ticks à frente com fila de 113. Havia duas causas.
    - A reconciliação de um cliente parado já o põe no tick do servidor, e o salto somava o atraso de novo.
    - Os snapshots que já estavam no caminho ainda diziam "atrasado", e o salto se repetia.
    - Agora o salto desconta o que a reconciliação já avançou e só lê snapshots em que o servidor já recebeu input mandado depois do último ajuste (último input = `tick + buffer`). Fila acima de `targetBuffer + 8` segura a simulação de uma vez até voltar ao alvo.
    - Teste: com a aba parada 3 s, o cliente volta em ~20 ticks e a fila fica ≤ 6.
- **Correção mais suave:** ×0,88 por tick (some em ~0,3 s) em vez de ×0,82. O pior passo por frame do inimigo virando caiu um pouco (p95 5,1 → 4,8 px a 2,2 px/tick de velocidade). O resto vem da extrapolação: quem vira de direção é corrigido ~170 ms depois. Interpolar os outros jogadores no passado é a alternativa (com rewind para projéteis) e fica para quando precisar.
- **Ping no protocolo:** `ping { id }` → `pong { id, late }`, ~1 por segundo. `late` = inputs desse jogador que chegaram depois do tick deles. Numa conexão confiável (WebSocket), é o que mais se parece com perda.
- **`client.stats`:** `rtt`, `jitter`, `gapMs` (maior intervalo entre snapshots no último segundo), `stalls` (intervalos > 150 ms), `lateInputs`, `adjustments`. `NetClientOptions.now` troca o relógio (testes).
- **Painel F3:** `netDebugLines(stats, player)` (net) + `createDebugPanel` (web). O `vibe dev`/`build` liga sozinho em projetos com `net`: F3 mostra e esconde (e lembra), `?debug` na URL abre direto. Fica fora da UI do jogo e da simulação.

**Parte 11 (perfil do jogador ao entrar: nome):**
- **Cliente:** `NetJoinRoom({ room | type | create, profile: { name } })`, ou `createRoomClient(world, link, { profile })` como padrão (o do pedido vence). O `profile` vai na mensagem `join` (campo opcional: o protocolo continua 1). No `rejoin` não vai: o servidor guarda o da entrada.
- **Fronteira:** `defineRoom(id, { ..., profile: { name: t.string({ maxLength: 16 }) } })`. O hub valida antes de criar ou ocupar a sala (`RoomDef.resolveProfile`): objeto JSON de até `MAX_PROFILE_BYTES` (1024), copiado por `JSON` (sem protótipo, função ou `undefined`); com schema, cada `t.string` perde caracteres de controle e espaço nas pontas e é cortado no `maxLength` (vazio = default), e o resto é validado e completado como as regras (campo desconhecido ou tipo errado: `reject` com código `profile-invalid` e o campo na mensagem; o cliente recebe `NetFailed`). Sem schema, aceita qualquer JSON pequeno. A limpeza de texto é só no primeiro nível do perfil.
- **Entrega:** `NetServer.connect(link, profile)`; o servidor guarda por jogador e o jogo recebe em `NetPlayerJoined { player, profile }`. Na volta com o token, `NetPlayerBack { player, profile }` traz o mesmo perfil. Os clientes veem o resultado pelo estado (o jogo põe o nome num componente).
- **Testes:** limpeza e validação (texto longo, controle, tipo errado, campo desconhecido, grande demais, faltando → default), entrega por loopback, mantido na reconexão, padrão do `createRoomClient`, pedido recusado sem criar sala.
- **Template `shooter-2d-pvp`:** campo de nome no lobby (preenchido pelo save `player`, salvo a cada mudança; Enter entra rápido), mandado como perfil; `Fighter.name` (sem nome: a cor), `Label2D` acima de cada lutador, placar e faixa de vitória com nomes. Teste com dois clientes conferindo nomes no servidor, nos dois clientes e nos dois placares.

**Parte 12 (interpolação dos outros jogadores):** no teste online, o inimigo ainda parecia "lagado". O painel mostrou rede boa (ping 90 ms, fila 1) e 673 correções: eram os outros jogadores, previstos à frente com o último input e corrigidos a cada mudança de direção. É o padrão dos shooters (Source, Overwatch, Valorant):
- **Você:** previsto, com resposta na hora, e reconciliado. Não mudou.
- **Os outros:** desenhados ~100 ms no passado, deslizando entre posições reais do servidor.
  - O jogo marca de quem é cada entidade com `NetOwner({ player })` (`@vibe-engine/net`).
  - No cliente de outro jogador, essas entidades são desenhadas no `renderTick` (snapshot mais novo − `interpolationTicks`, padrão 6), interpoladas entre os dois snapshots em volta.
  - A interpolação entra como `visualOffsets`: a simulação continua prevista por baixo (colisões e tiros iguais aos do servidor), e o renderer, os rótulos e a mira (`by`) usam o que a tela mostra.
  - Teletransporte (respawn) pula, não desliza.
  - Sem `NetOwner`, a entidade segue a simulação prevista.
- **Lag compensation:** o input leva `view` (o `renderTick`) junto dos acertos, e o servidor aceita a posição vista desde esse tick.
- **Medido** na rede emulada (100 ms + jitter de 20 ms, o outro em zigue-zague):
  - antes: passo do inimigo na tela p95 5,1 px / máx. 6,6 px por tick, 65 correções;
  - agora: p95 2,2 / máx. 2,2 (a velocidade de andar), 0 correções.
- **Preço:** você vê os outros ~100 ms no passado. A lag compensation cobre os tiros instantâneos. Bala simulada no servidor que acerta você chega na tela um pouco depois do dano.
- **`NetClientOptions.interpolationTicks`:** `0` desliga.

**Parte 13 (sem bala do nada, sem teletransporte, tiro de projétil compensado):** no playtest com bots, apareceram balas do nada, travadas e teletransportes do inimigo, e o knockback demorava. O que mudou:
- **Bala dos outros só aparece quando existe no momento desenhado.**
  - A previsão criava a bala de outro jogador antes do tiro que você vê (e às vezes uma bala que o servidor nunca disparou).
  - Agora, entidade de outro jogador (`NetOwner`) que ainda não existe no snapshot interpolado fica em `world.visualHidden`. É só visual: os renderers e os rótulos pulam essas entidades.
  - Repro com jitter: antes 10 de 16 balas nasciam longe da arma vista; agora 0. Elas aparecem a menos de 40 px do cano (o cano mais um intervalo de snapshot de voo).
- **Relógio de desenho suave e atraso adaptativo.**
  - O `renderAt` anda 1 tick por tick e acelera ou freia até 10% para seguir o alvo, sem saltos. Só salta se estiver mais de 3× o atraso fora (entrada ou aba dormindo).
  - O atraso cresce na hora para cobrir o maior intervalo entre snapshots do último segundo (+2 ticks) e diminui 1 tick por segundo de calma. `stats.interpDelay` mostra o atraso atual.
  - Com jitter de 150 ms, os teletransportes do outro jogador caíram de 3 para 0.
- **Lag compensation de projétil.**
  - `raycast`/`overlap` aceitam `key` (nome estável da consulta, ex.: o id da bala). O cliente manda só os acertos, por chave (`keyed` no input), e o servidor procura pela chave em vez da ordem.
  - No template, a bala virou um raio que varre o próprio trecho a cada tick com `by` = dono e `key` = id. O acerto é julgado contra onde o atirador via o alvo (interpolado) e é confirmado pelo servidor contra o caminho real.
  - Saiu a colisão por trigger da física para balas.
- **Efeitos onde está o desenho:** `shownPosition(world, id)` (2d) = posição + deslocamento visual. As faíscas e o som do acerto saem de onde o jogador vê o alvo, no instante em que a bala toca.
- **F3:** `correções N (suas M)`, em que M conta só as suas entidades. É a previsão errando quando você leva tiro, porque o knockback é do servidor. Também mostra quanto atrás os outros estão desenhados.
- **Limite:** a reação do inimigo (knockback, morte) chega com o atraso da interpolação (~RTT/2 + intervalo de snapshot + atraso), como em todo shooter com servidor autoritativo. O feedback do acerto é imediato.

**Parte 14 (projétil no presente de quem leva):** no playtest em produção (~115 ms de RTT), continuava o "tomei tiro de uma bala que não vi". A bala dos outros era desenhada no passado do atirador, uns 16 ticks atrás do seu presente (atraso da interpolação mais o adiantamento da previsão), cerca de 90 px a 340 px/s. Medido com 19 acertos: em 4 a bala nem aparecia e em 15 estava a uns 100 px quando o dano chegava.
- **`NetOwner({ player, view: 'present' })`:** nos outros clientes, a entidade é desenhada no presente de quem vê, e não interpolada.
  - Ela nasce no ponto do primeiro snapshot que a contém (o cano, no tick do servidor) e alcança a posição prevista em linha reta em até 6 ticks.
  - Enquanto nenhum snapshot a confirma (a previsão só acha que o outro atirou), fica em `visualHidden`.
  - O padrão continua `'past'`, para personagens.
- **No template:** a bala usa `view: 'present'` e é julgada no presente, sem `by`/`key`. Ela é lenta e dá para desviar. O rifle e a faca continuam com lag compensation.
- **Medido:**
  - Com lag compensation de projétil, foram 19 acertos e em 7 a bala estava a mais de 24 px.
  - Sem ela, foram 14 acertos, só 2 longe e nenhum invisível.
  - O teste `getting shot` cobre isso.

**Parte 15 (bancada de rede, `vibe net bench`):** primeiro passo do plano "net v2". A bancada mede antes de mudar qualquer padrão.
- **Perda de pacote no `createLoopback`:** `lossPercent` com dois modos.
  - `mode: 'reliable'` imita o WebSocket/TCP: a mensagem perdida chega depois de ~RTT + 200 ms e segura as de trás.
  - `mode: 'unreliable'` imita UDP: ela some.
- **`vibe net bench`:** sobe 1 servidor e N clientes do próprio projeto numa rede emulada, com relógio virtual e input aleatório com seed nas ações do `defineInput`. Mesma seed dá a mesma partida.
  - **`remote`:** como as entidades dos outros aparecem na tela. Passo por tick e **tranco** (variação do passo, onde correção e engasgo aparecem), além de teletransportes.
  - **`own`:** o mesmo para as suas entidades.
  - **Demais medidas:** correções, quanto no passado os outros são desenhados, ticks re-simulados por snapshot, CPU por tick (cliente e servidor), banda por jogador e perdas.
  - **Saída:** o resultado fica em `.vibe/runs/<runId>/bench.json`.
- **Linha de base (template `shooter-2d-pvp`, 2 clientes, 20 s, snapshot a cada 3 ticks):**

| rede | outros: maior passo / maior tranco | seus: maior tranco | correções | desenhados no passado (média / máximo) | re-sim por snapshot | banda (desce / sobe) |
|---|---|---|---|---|---|---|
| 50±10 ms, sem perda | 16 / 10,4 px | 14,7 px | 77 | 100 / 100 ms | 9,9 ticks | 29 / 8,8 KB/s |
| 57±20 ms, 2% de perda (TCP) | 18 / 12,3 px | 28,3 px | 114 | **387 / 417 ms** | 12,2 ticks | 30 / 8,8 KB/s |

Com perda no TCP, os outros passam a ser desenhados ~4× mais no passado. A interpolação adaptativa cobre os buracos da retransmissão. É o "atrasado e mole" do playtest; as próximas fases atacam isso.

**Parte 16 (config de rede de ponta a ponta):**
- **Opções do `vibe.config.ts`:** o `net` virou `NetConfig` (core): `snapshotRate` (Hz; `snapshotEvery` continua aceito), `interpolation: { delayMs } | false`, `smoothing.teleport`, `input.targetBuffer` e `lagCompensation`.
- **Validação:** feita por `netConfigProblem`; campo desconhecido ou valor fora da faixa falha com o nome do campo.
- **Tradução para os dois lados:** `netSettings(config)` monta as opções do cliente e do servidor. É usado pela entrada gerada do browser (`createRoomClient`), pelo servidor gerado (`server.mjs`), pelo `vibe serve` e pelo `vibe net bench`.
- **Padrões e valores em vigor:** os padrões estão em `NET_DEFAULTS`, lido pelo cliente e pelo servidor. `effectiveNet(config)` mostra o que vale de fato (`vibe info`).
- **Comportamento:** nenhum padrão mudou.

**Parte 17 (perda de pacote não atrasa mais os outros; snapshotRate medido):**
- **Atraso adaptativo:** segue o **p90** dos intervalos entre snapshots dos últimos 2 s (+1 tick), entre o atraso base e o teto `maxMs` (padrão 250 ms). Antes seguia o **maior** intervalo do último segundo, sem teto. A retransmissão rara do TCP deixa de empurrar todos para o passado.
- **Buraco na rede (extrapolação):** os outros seguem a linha dos dois últimos snapshots por até `extrapolateMs` (padrão 100) e depois param.
- **Volta da extrapolação:** quando o snapshot atrasado chega, a diferença entre o caminho chutado e o real some em ~5 ticks, em vez de saltar.
- **Atraso base:** sem `delayMs`, são 2 intervalos de snapshot, e acompanha o `snapshotRate`.
- **Novas opções:** `interpolation: { delayMs, maxMs, extrapolateMs }`. `stats.extrapolating` diz se está extrapolando agora.
- **Medido** (template shooter, 57±20 ms, 2% de perda TCP, 20 s): outros no passado, média de **387 → 100 ms**; tranco máximo 12 → 15 px (p99 2,7 → 3,5). O "atrasado e mole" vira, no máximo, um tranquinho ocasional.
- **Taxa de snapshots** (mesma rede, atraso base = 2 intervalos):

| snapshots/s | outros no passado | banda (desce, por jogador) | tranco com 2% de perda (máx / p99) |
|---|---|---|---|
| 20 (padrão) | 100 ms | 30 KB/s | 15 / 3,5 px |
| 30 | 76 ms | 44 KB/s | 18 / 4,1 px |
| 60 | 58 ms | 86 KB/s | 28 / 5,9 px |

O padrão continua 20 Hz: mais snapshots aproximam os outros do presente, mas custam banda e, no TCP com perda, tremem mais. Jogo de reação rápida em rede boa pode usar `snapshotRate: 30` ou 60. O transporte sem garantia (fase 6) deve mudar essa conta.

**Parte 18 (rollback só quando a previsão errou):**
- **`prediction.skipWhenMatching`** (padrão ligado): o cliente guarda o estado previsto nos ticks em que chegam snapshots. O intervalo é deduzido dos snapshots recebidos. Se o snapshot do servidor bate com o previsto, não restaura nem re-simula.
- **"Bate" com tolerância:** números a até `tolerance` (padrão 0,01 px/m), porque o Rapier re-simulado difere em milésimos (o estado interno dele não é restaurado). Objeto vazio conta igual a ausente (o servidor omite input vazio).
- **Mudança fora do tick:** `world.externalWrites` conta mudanças de estado feitas fora de um tick (testes, ferramentas, código fora dos systems). Se houve alguma desde a última sincronização, reconcilia mesmo batendo; a autoridade do servidor continua valendo.
- **`prediction.remote`:** `'extrapolate'` (padrão) repete o último input dos outros; `'hold'` usa input neutro. É opção para jogos em que o chute incomoda mais do que o custo.
- **Medido** (template shooter, 57±20 ms, 20 s):

| previsão | re-sim por snapshot | CPU do cliente p95 | correções | trancos (seus / dos outros, máx) |
|---|---|---|---|---|
| sem pular (antes), sem perda | 11,4 | 1,16 ms | 104 | 14,7 / 12,3 px |
| **pular quando bate (padrão), sem perda** | **1,0** | **0,33 ms** | **20** | 14,7 / 12,3 px |
| sem pular, 2% de perda | 12,2 | 1,61 ms | 114 | 28,3 / 15,4 px |
| **pular quando bate, 2% de perda** | **2,1** | **1,25 ms** | **80** | 28,3 / 15,4 px |
| `remote: 'hold'`, sem perda | 11,4 | 1,59 ms | 106 | 14,7 / 12,3 px |

Com `hold`, a previsão dos outros quase nunca bate com o servidor, então quase tudo re-simula. Por isso não é o padrão. O teto de re-simulação (`maxResimTicks` do plano) ficou de fora: o cliente que dormiu já entra direto no tick do servidor.

**Parte 19 (lag compensation: o servidor volta no tempo):**
- **`lagCompensation.mode: 'rewind'`:** nas consultas com `by`, o servidor põe as entidades dos outros jogadores (`NetOwner` com `view: 'past'`) onde estavam no tick que o atirador desenhava e ignora as posições que o cliente afirma.
  - O tick desenhado (fracionário) vai com **todo** input (`view`), interpolado entre dois ticks do rastro do servidor.
  - Fecha a janela de trapaça do `'validate'`, que aceita posições a até 32 px do caminho real.
  - Teste: acerto forjado a 28 px vale no `validate` e não vale no `rewind`. Alvo atravessando a linha: sem compensação erra, com `rewind` acerta o que o atirador viu.
- **`'validate'` continua o padrão:** serve também para entidades sem `NetOwner` (desenhadas pela previsão).
- **`maxRewindMs`:** limite em tempo, convertido com o `tickRate`. `maxTicks` continua aceito.
- **Template shooter:** passou para `rewind` (lutadores e armas têm `NetOwner`).
- **Input redundante:** fica para a fase do transporte sem garantia, onde input se perde. No WebSocket ele nunca se perde.

**Parte 20 (canal sem garantia, pronto para WebTransport/WebRTC):**
- **`Link`:** ganhou `datagrams` e `send(m, { reliable: false })`. Com `datagrams`, input, snapshot e ping vão pelo canal que pode perder e chegar fora de ordem, sem segurar os de trás. Lobby, `join`, `hello` e `leave` continuam em ordem. O WebSocket não tem `datagrams`, então nada muda nele.
- **Snapshot perdido:** o próximo vem como diferença contra a última base que o cliente confirmou (já era assim). Os eventos (som do tiro dos outros) vão desde o último snapshot confirmado, e o cliente descarta os repetidos. Um snapshot perdido não perde som.
- **Input perdido:** cada mensagem repete os últimos `net.input.redundancy` ticks (padrão 3). Nos ticks antigos vai só tick e valores, mais o que o jogador viu se houve tiro. O servidor ignora tick já aplicado ou já na fila.
- **Loopback:** `createLoopback({ mode: 'unreliable' })` dá um link com os dois canais. O `vibe net bench --mode unreliable` mede.
- **Medido** (template shooter, 57±20 ms, 30 s):

| perda | transporte | outros no passado (média / máx) | tranco dos outros (máx / p99) | seu tranco (máx / p99) | correções | sobe / desce |
|---|---|---|---|---|---|---|
| 0% | WebSocket (TCP) | 100 / 100 ms | 12,3 / 2,2 px | 14,7 / 6,1 px | 20 | 9,6 / 28,7 KB/s |
| 2% | WebSocket (TCP) | 102 / 150 ms | 17,9 / 3,3 px | 28,3 / 8,4 px | 90 | 9,5 / 29,4 KB/s |
| 2% | datagramas | 100 / 100 ms | 12,3 / 2,2 px | 14,7 / 6,1 px | 31 | 34,7 / 33,1 KB/s |
| 5% | WebSocket (TCP) | 138 / 250 ms | 29,3 / 3,7 px | 54,1 / 14,4 px | 131 | 9,6 / 30,8 KB/s |
| 5% | datagramas | 102 / 133 ms | 12,3 / 2,3 px | 14,7 / 6,1 px | 28 | 32,3 / 33,3 KB/s |

Com datagramas, 5% de perda fica igual a rede sem perda. O preço é o upload (~3×), por causa da redundância do input.

**Parte 21 (WebRTC, ADR-0011):** `net.transport: 'webrtc'` abre, além do WebSocket, um DataChannel não ordenado e sem retransmissão.
- **Negociação:** pelo próprio WebSocket (`upgradeLink` no cliente, `acceptRtc` no servidor).
- **Servidor:** usa `node-datachannel`, peer dependency opcional.
- **Opções em `net.rtc`:** `ports`, `udpMux`, `announcedIp` (ou `VIBE_RTC_IP`) e `iceServers`.
- **Sem UDP:** se o canal não abre, tudo segue pelo WebSocket.
- **Build:** o `vibe build` instala a biblioteca na imagem e expõe a porta UDP.
- **Teste:** um teste usa WebRTC real em localhost; o input vai por datagrama e o jogo converge.

**Sem servidor (opcional): `net.transport: 'p2p'`.** Para quem não quer hospedar um servidor. A aba de quem cria a sala roda o `RoomHub` (as mesmas salas, o mesmo lobby e as mesmas regras do servidor WebSocket) e os outros entram por um código de sala, por WebRTC, com o [atyha](https://github.com/ngspades/atyha) (os dois se acham por relays Nostr públicos). Quem não ligar a opção não vê nenhuma mudança.
- **Ligar:** `net: { transport: 'p2p', p2p: { app: 'meu-jogo-3f9a6c1e7b2d4a80' } }` e `@vibe-engine/p2p` nas dependências do projeto. O `app` é o id do jogo no atyha: **longo e aleatório** (16 a 64 bytes, gerado uma vez, não é segredo). Ele separa as suas salas, e a lista de salas públicas, das de qualquer outro programa que use o atyha; o config recusa ids curtos.
- **O jogo não muda:** o lobby (`NetListRooms`, `NetJoinRoom`, `NetRoomsListed`...), os `*.room.ts`, a reconexão por token e as opções de `net` (interpolação, predição, lag compensation) são os de sempre. Só o transporte é outro: `channelLink` põe o canal confiável do atyha atrás do mesmo `Link` do WebSocket.
- **Tela inicial:** o `vibe dev`/`vibe build` geram uma tela com criar sala (opcionalmente pública, com senha), entrar por código e a lista de salas públicas. A sala vai para a URL (`#sala=CODIGO`) e há botões de compartilhar o link e de QR code (para abrir no celular, em endereço alcançável pela rede dele, ex.: `vibe dev --host`); quem abre o link entra direto.
- **Vaga de quem caiu:** quem fecha a aba ou perde a rede continua dono da vaga por alguns segundos (volta com o token, também depois de recarregar a página), mas quem chega sem token fica com ela se a sala só estiver cheia por causa disso (`RoomHubOptions.yieldAwaySeats`, ligado no P2P; `NetServer.release(player)` faz isso por baixo). A lista de salas não conta quem caiu.
- **Sem servidor:** o `vibe dev` não sobe servidor, o `vibe build` gera só o site estático e o `vibe serve` recusa (não há o que servir).
- **O que muda para o jogador:** o host é o servidor. Se ele fechar a aba, a partida acaba (os convidados veem "partida encerrada"); tem que manter a aba aberta (o relógio do servidor roda em um Worker, então trocar de aba não o segura). A latência é a do WebRTC entre os dois; sem TURN, redes com NAT simétrico podem não conectar (`net.rtc.iceServers` aceita STUN/TURN).
- **Limites desta primeira versão:** só o canal confiável (como o WebSocket; sem datagramas); uma aba host por sala; o servidor autoritativo roda no navegador do host, então não serve para jogo competitivo contra trapaça do próprio host.

## Código ilustrativo

```ts
import { defineRoom, networkProfile } from '@vibe-engine/engine/net';

export const ArenaRoom = defineRoom({
  id: 'arena', maxPlayers: 8,
  profile: networkProfile('realtime-authoritative', {
    tickRate: 30, snapshotRate: 15, prediction: true,
    reconciliation: true, interpolation: true,
  }),
  onJoin(ctx, player) {
    ctx.spawn('player', { ownerId: player.id, position: ctx.spawns.next() });
  },
  onInput(ctx, player, input) {
    ctx.validateAndApplyMovement(player, input);
  },
});
```

SDK externo não deve obrigar developer a importar Colyseus diretamente. Essa API é proposta; ainda não existe.

## Multiplayer Lab / agente testador

O runner inicia **1 servidor headless + 2 clientes**, define RTT/jitter/loss e inspeciona state client/server. Testes:

- player1 entra, player2 entra, ambos recebem `NetworkIdentity` e spawn válido;
- player1 move; server confirma; player2 observa posição remota interpolada;
- client prediction não bloqueia esperando server; drift converge após ACK;
- tentativa de cliente aumentar score/health é rejeitada;
- desconexão/reconexão conforme grace period; falha segura fora da janela;
- vários rooms e bots sintéticos, tick CPU/memory, bytes/client, p95 tick e packet queue;
- version mismatch recusa join com erro acionável.

**Não inventar metas** como 200 jogadores/processo ou 120 FPS em qualquer máquina; medir por cenário. Mínimo inicial: duas instâncias estáveis em uma arena simples.

## Headless fleet e Cloud

Um container por build/versão de jogo pode hospedar múltiplas rooms; room por processo para workloads grandes. Control Plane publica artifacts, aloca região/worker e emite token; data plane executa simulação. Redis pode coordenar descoberta; Postgres mantém dados persistentes de jogo sem writes de posição por tick. Game Cloud opcional; servidor local/self-host deve continuar suportado. Segurança: sandbox/process isolation por deploy, quotas, secrets separados, logs por tenant, draining na atualização e rollback.

## Dependências e riscos a validar

Browser transport (latência e confiabilidade), physics determinism client-server, servidor tick vs snapshot, pace de input, replay semantics, payload binary, delta baseline invalidation, interest management, rollback/hit-reg, versioning, cloud region and allocator. Nenhum protocolo universal foi confirmado neste chat.
