# RFC-001: API do Core (ECS, cenas, scheduler, eventos, resources, saves)

- **Status:** ACEITO em 2026-11-30 (issue #2). É contrato de API, ainda **não implementado** além do `World` mínimo (seção 16).
- **Decide:** como se escreve um jogo em vibe-engine: arquivos, ids, componentes, systems, eventos, listeners, prefabs, cenas, resources, saves, input, UI e assets. Também fixa a ordem do tick, o formato de snapshot e as regras de determinismo.
- **Não decide:** rede (RFC-004, `multiplayer-netcode.md`, detalhar antes da Fase 3), Agent Runtime (RFC-002, #3) e protocolo do Runtime Controller (RFC-003, #4), ambos antes da Fase 2, shader custom e compressão de assets (ADRs próprios). Aqui só **reservamos nomes** (`net`, `visibility`) para que a RFC-004 não quebre a API.
- **Referência concreta:** `examples/projects/coin-run-2d` e `examples/projects/voxel-sandbox` seguem esta RFC. Quando exemplo e RFC divergirem, a RFC vale e o exemplo é bug.

## 1. Princípios

1. **Código é a fonte da verdade.** Tudo é TS em disco; não existe arquivo de cena binário nem estado que só um editor entende.
2. **Estado mora em componentes e resources.** Systems, listeners e prefabs são funções sem estado próprio. Não há `this.timer`, variáveis de módulo mutáveis nem flags escondidas no `world`. Por isso snapshot, replay, HMR e rede enxergam tudo.
3. **Toda simulação é determinística por tick.** Mesmo seed + mesma cena + mesmos inputs por tick = mesmo estado (hash), na mesma versão de engine + Rapier (ADR-0006).
4. **Ids estáveis e legíveis em tudo.** Entidades, componentes, eventos, systems, listeners, prefabs, resources e saves têm id string que aparece em logs, traces, MCP e mensagens de erro.
5. **Uma forma de fazer cada coisa.** Agentes e humanos acertam mais quando não há dois jeitos equivalentes.

## 2. Arquivos, ids e descoberta

**Regra de assinatura:** toda função `define*` recebe **o id como primeiro argumento** e a especificação como segundo. Exceções: `defineScene` (o id é o nome do arquivo), `defineInput` e `defineConfig` (um por projeto).

| Sufixo | Exporta | Id | Descoberta |
|---|---|---|---|
| `*.scene.ts` | `export default defineScene({...})` | nome do arquivo (`level-1`) | automática |
| `*.component.ts` | `defineComponent('Player', ...)` | PascalCase | automática |
| `*.events.ts` | `defineEvent<P>('coin.collected')` | `dominio.nome` | automática |
| `*.resource.ts` | `defineResource('VoxelWorld', ...)` | PascalCase | automática |
| `*.save.ts` | `defineSave('progress', ...)` | kebab-case | automática |
| `*.system.ts` | `defineSystem('player.controller', ...)` | `dominio.nome` | por import (a cena lista) |
| `*.listener.ts` | `defineListener('audio.sfx', ...)` | `dominio.nome` | por import (a cena lista) |
| `*.prefab.ts`, `*.ui.ts` | `definePrefab('slime', ...)` | kebab-case | por import |
| `*.map.ts` | `export default defineMap('level-1', { legend, rows })` | kebab-case | automática |
| `*.input.ts` | `export default defineInput({...})` | — | `vibe.config.ts > input` |
| `*.worker.ts` | `defineWorker('mesher', ...)` | kebab-case | `vibe.config.ts > workers` |
| `*.room.ts`, `*.client.ts` | multiplayer (RFC-004) | — | `vibe.config.ts > multiplayer` |
| `*.test.ts`, `*.net.test.ts` | testes | — | `vibe test` |
| sem sufixo | TS comum (lógica pura) | — | import |

- "Automática" = registrada mesmo sem import (o MCP lista todos os componentes do projeto, por exemplo). "Por import" = só existe se alguém importar; a cena decide quais systems/listeners rodam e em que ordem.
- Id duplicado é **erro de boot** com os dois arquivos e linhas.
- Pastas por tipo (`systems/`, `components/`) são o padrão dos templates; organizar por feature também funciona porque a descoberta é por sufixo.
- Reservados para depois (formato definido no feature map, sem contrato aqui): `*.material.ts`, `*.shader.ts`, `*.fsm.ts`, `*.data.ts`, `*.theme.ts`, `*.style.ts` (RFC-005).

## 3. Componentes e schema `t.*`

```ts
import { defineComponent, t } from '@vibe-engine/engine';

export const Player = defineComponent('Player', {
  speed: t.number({ default: 140, min: 0, unit: 'px/s' }),
  facing: t.enum(['left', 'right'], { default: 'right' }),
  invulnerableFrames: t.int({ default: 0 }),
});

// Criar dados: chamar o componente. Campos omitidos recebem o default.
Player({ speed: 200 });
```

**Tipos:** `t.number`, `t.int`, `t.boolean`, `t.string`, `t.enum([...])`, `t.vec2`, `t.vec3`, `t.quat`, `t.color`, `t.entity` (referência por id), `t.array(item)`, `t.record(chave, valor)`, `t.object({...})`, `t.optional(tipo)`.

**Opções de campo:** `default`, `min`, `max`, `maxLength`, `unit`, `doc`. Reservadas para a RFC-004: `net: 'server' | 'predicted' | 'local'` e `visibility: 'owner'` (por campo ou no 3º argumento, para o componente inteiro).

Regras:

- Dados são **JSON puro**: sem funções, classes, `Map`, `Set` ou `Date`. É o que permite snapshot, replay, save e rede.
- O schema gera o tipo TS (`typeof Player.Type`), valida no spawn (erro aponta entidade, componente, campo e arquivo) e alimenta o MCP (`component_schema`).
- Mudar o schema durante `vibe dev` reinicia a sessão e avisa. Nunca há migração silenciosa de estado em memória.
- Componente sem campos é uma **tag**: `defineComponent('Grounded', {})`.

## 4. Entidades

- **Id string estável**, dado pelo código: `spawn('player', ...)`, `spawn(\`coin-${i}\`, ...)`. Não existe id numérico exposto.
- Id gerado em tempo de jogo precisa ser determinístico: derive de outro id (`burst:coin-3`) ou use `random.id()` (seed da sessão).
- **Filhos:** id `pai/nome` (`player/camera`). Criados com `entity.spawnChild('camera', [...])` ou pelo `children` do prefab. Despawn do pai remove os filhos.
- **`hidden`:** flag embutida (`spawn(id, comps, { hidden: true })`, `entity.show()`, `entity.hide()`, `entity.visible`). Renderer e UI a respeitam; ela entra no snapshot.
- **Ordem:** queries devolvem entidades em **ordem de spawn**. É a ordem estável que o determinismo exige.

```ts
interface EntityRef {
  readonly id: string;
  readonly visible: boolean;
  has(c: ComponentDef): boolean;
  read<C>(c: ComponentDef<C>): Readonly<C>;   // leitura
  write<C>(c: ComponentDef<C>): C;            // mutável; a escrita vai para o trace
  add(init: ComponentInit): void;             // estrutural (ver §6)
  remove(c: ComponentDef): void;              // estrutural
  child(name: string): EntityRef;
  spawnChild(name: string, comps: ComponentInit[]): EntityRef;
  show(): void;
  hide(): void;
}
```

## 5. Systems

```ts
export const PlayerController = defineSystem('player.controller', {
  stage: 'fixedUpdate',            // padrão
  query: [Player, RigidBody2D],    // entidades que têm todos
  optional: [Grounded],            // podem ter (e.has(Grounded))
  reads: [PlayerHurt],             // eventos que este system lê
  after: ['input.mapping'],        // ordem explícita dentro do stage
  before: [],
  every: { seconds: 30 },          // ou { ticks: 10 }; padrão: todo tick
  net: 'shared',                   // reservado (RFC-004): 'shared' | 'server' | 'client' | 'predicted'
  update(ctx) { /* síncrono */ },
});
```

**Stages:** quatro, e a diferença entre eles é **quando** rodam:

| Stage | Roda | Determinístico / no replay | Headless | Uso |
|---|---|---|---|---|
| `fixedUpdate` | todo tick, antes da física | sim | sim | input → movimento, IA |
| `postPhysics` | todo tick, depois da física | sim | sim | contatos, regras, dano |
| `update` | todo tick, depois de `postPhysics` | sim | sim | fluxo de jogo, menus, UI, saves |
| `render` | todo frame de render, só no cliente | não | **não roda** | câmera suave, streaming de malha, efeitos |

- **Toda lógica de jogo roda por tick**, inclusive menus (`update`). Só `render` roda por frame. Diferente da Unity, onde `Update` é por frame.
- `render` só escreve o que é visual ou local: entidades criadas no próprio cliente (malhas, partículas), câmera e input local (`input.set`). Não emite eventos nem escreve componentes de simulação. Em dev, violar isso é erro.
- **Ordem dentro do stage:** a ordem da lista `systems` da cena, ajustada por `after`/`before`. Ciclo é erro de boot.
- **Pausa de gameplay:** `world.pause()` congela `fixedUpdate`, a física e `postPhysics`; `update` e `render` continuam (menus funcionam). O pause do Runtime Controller (debug) é outra coisa e congela tudo.
- **Systems são síncronos.** `async update` é erro. Trabalho assíncrono (conectar, carregar, worker) é **pedido** dentro do system e o resultado chega num tick seguinte como evento (`NetReady`, `NetFailed`, ...). O resultado de worker sem evento só pode afetar visual (`render`).
- `every` conta tempo de simulação, nunca relógio de parede.

### Contexto (`ctx`)

O mesmo objeto chega a systems, listeners, `setup` de cena e funções `text`/`bind` de UI (nestas, somente leitura). Desestruture o que usar.

```ts
interface SystemContext {
  world: WorldApi;                 // §4, §6: entity, spawn, despawn, exists, ensure, query, pause, resume
  entities: EntityRef[];           // resultado de `query`, em ordem de spawn
  events: { read<P>(e: EventDef<P>): readonly P[] };  // só eventos declarados em `reads`
  emit<P>(e: EventDef<P>, payload: P): void;
  input: InputState;               // input do jogador local (single-player, ou o próprio cliente)
  inputOf(playerId: string): InputState;  // input de um jogador específico (systems que rodam para todos)
  resource<R>(r: ResourceDef<R>): R;
  time: { tick: number; dt: number; elapsed: number; sinceLastRun: number };  // segundos
  random: SeededRandom;            // int, float, pick, shuffle, id; seed = sessão + id do system + tick
  scene: { id: string; next: string | null; params: unknown;
           go(id: string, opts?: { params?: unknown; delay?: { seconds: number } | { ticks: number } }): void;
           restart(opts?: { delay?: { seconds: number } | { ticks: number } }): void };
  local: { entity: EntityRef | null; playerId: string | null };  // cliente: o jogador desta máquina
  metrics: { record(name: string, value: number, tags?: object): void; get(name: string): Percentiles };
  app: { quit(): void };           // no browser é no-op
  // Multiplayer (RFC-004): net, room.
}
```

**`input` × `inputOf`:** em single-player, `input === inputOf(local.playerId)`. Em systems que rodam para vários jogadores (servidor, predição), use `inputOf(ownerId)`; `vibe check` acusa `input` em system com `net: 'shared' | 'server' | 'predicted'` num projeto multiplayer. É por isso que o coin-run usa `input` e o voxel usa `inputOf`.

**`local.entity`:** o jogador desta máquina. Em UI, o alias de id `'local-player'` em `bind` aponta para a mesma entidade.

## 6. Mudanças estruturais (spawn, despawn, add, remove, cena)

- `spawn`, `despawn`, `add` e `remove` viram **comandos aplicados no fim do stage**, depois dos listeners desse stage. Dentro do stage ninguém vê entidade "meio criada" ou "meio removida". Listeners de `CoinCollected` ainda leem a moeda que acabou de ser coletada.
- `write` é imediato (o próximo system do mesmo stage já vê o valor).
- `scene.go` e `scene.restart` são aplicados no **fim do tick**. Com `delay`, contam ticks de simulação. Pedir duas trocas no mesmo tick é erro.
- `world.ensure(id, factory)` devolve a entidade, criando-a se não existir. Útil em `render`.

## 7. Eventos e listeners

```ts
export const CoinCollected = defineEvent<{ coin: string; value: number; score: number }>('coin.collected');

export const SoundEffects = defineListener('audio.sfx', (on) => {
  on(CoinCollected, () => playSound('audio/coin'));
  on(PlayerJumped, ({ fromGround }, ctx) => playSound('audio/jump', { pitch: fromGround ? 1 : 1.15 }));
});
```

- **Payload é JSON puro** (ids, números, strings), nunca uma referência de entidade ou objeto com métodos. Helpers fazem o trabalho: `pairWith(world, hit, Player)` em contatos de física.
- `events.read(E)` devolve **os payloads** emitidos desde a última execução deste system, em ordem de emissão. Cada system tem seu cursor: nada se perde nem é lido duas vezes, inclusive com `every`.
- Ler evento não declarado em `reads` é erro. Isso dá ao MCP e ao trace o grafo de quem depende de quê.
- **Listeners** rodam no fim do stage em que o evento foi emitido, antes dos comandos estruturais. Ordem: a lista `listeners` da cena, depois a ordem dos `on(...)`. Eventos emitidos por listeners são entregues na mesma passada; mais de 8 níveis de cadeia é erro (loop).
- Eventos da engine: física (`TriggerEnter`, `CollisionEnter`...) são emitidos pelo passo de física e lidos em `postPhysics`. UI (`UiClicked`, `UiChanged`) e input são emitidos no início do tick, junto com a amostragem de input.
- System × listener: system responde "a cada tick, o que muda?"; listener responde "quando X acontecer, o que fazer?".

## 8. Prefabs

```ts
export const slime = definePrefab('slime', (p: { fromX: number; toX: number; y: number }) => [
  Transform2D({ x: p.fromX, y: p.y }),
  Patrol({ fromX: p.fromX, toX: p.toX }),
  Hazard({ damage: 1 }),
]);

// Com filhos:
definePrefab('turret', () => ({
  components: [Transform2D({ x: 0, y: 0 }), Turret({})],
  children: { barrel: [Transform2D({ x: 8, y: 0 }), Sprite({ asset: 'sprites/barrel' })] },
}));
```

- Função pura: params → componentes. Compor prefabs = espalhar arrays (`[...base(), Extra({})]`).
- O trace registra `spawn` com prefab + params, não só os componentes finais.
- `*.ui.ts` é um prefab de UI (§12).

## 9. Cenas

```ts
export default defineScene({
  systems: [PlayerController, PatrolSystem, PickupsAndDamage, LevelRules],
  listeners: [SoundEffects, CoinBurst],
  next: 'level-2',                         // aparece em ctx.scene.next
  async setup({ spawn, resource, params }) {
    spawn('player', player({ x: 32, y: 220 }));
  },
});
```

- Id = nome do arquivo sem `.scene.ts`. Usado por `vibe run --scene`, testes e MCP.
- `setup` roda **antes do tick 0** (fase de carga) e **pode ser `async`** (ler listagem de saves, carregar assets). É o único ponto assíncrono permitido no fluxo do jogo.
- Trocar de cena destrói todas as entidades e resources da cena atual. Estado que atravessa cenas vai em save ou em `params`.
- **Estados e escopo de vida** (adicionado em 2026-11-30, P0): estados do jogo (menu, jogando, pausado) com `onEnter`/`onExit`, e entidades presas a um estado que somem ao sair (`spawn(id, comps, { scope })`). O contrato exato sai na #13.

## 10. Resources

Estado global que não é entidade (mundo voxel, grid de pathfinding, tabela de economia).

```ts
export const VoxelWorld = defineResource('VoxelWorld', {
  create: (params: { seed: number }) => ({ /* estado + funções de leitura */ }),
  ops: {                                   // únicas mutações permitidas durante a simulação
    setBlock: { do: (w, x, y, z, id) => prev, undo: (w, x, y, z, id, prev) => { /* ... */ } },
  },
  inspect: (w) => ({ loadedChunks: w.chunks.size }),   // obrigatório: resumo para MCP e snapshot
  serialize: (w) => ({ /* opcional: estado completo, para hash e HMR */ }),
  queries: { voxel_get: { input: { x: t.int(), y: t.int(), z: t.int() }, run: (w, i) => ({ /* ... */ }) } },
  net: { /* RFC-004 */ },
});
```

- Leitura é livre (`resource(VoxelWorld).get(x, y, z)`). Mutação na simulação só por `resource(R).ops.nome(...)`, que vai para o trace e pode ser replicada e desfeita.
- Em `render`, o cliente pode mexer em estado local do resource (carregar/descarregar chunks), nunca em dados de simulação.
- Sem `serialize`, o hash de estado usa `inspect` e o HMR reinicia a sessão quando o resource muda.
- `queries` vira tool MCP do próprio jogo.

## 11. Saves

```ts
export const Progress = defineSave('progress', {
  version: 2,
  schema: { unlockedLevels: t.array(t.string(), { default: ['level-1'] }), totalCoins: t.int({ default: 0 }) },
  migrations: { 2: (v1) => ({ /* v1 → v2 */ }) },
  storage: 'local',   // padrão; 'chunked' para saves grandes; 'cloud' fica reservado (futuro, opcional)
});
```

- API: `saves.load(Save, slot)`, `saves.save(Save, slot, value)`, `saves.update(Save, slot, fn)`, `saves.reset(Save, slot)`, `saves.list(Save)`.
- **Síncrona dentro do tick, I/O fora dele:** a engine carrega os slots no boot e mantém cache em memória. `load` lê o cache; `save`/`update` atualizam o cache e enfileiram a gravação, feita depois do tick. Cada gravação aparece no trace como `save.written`.
- Storage por ambiente, sem mudar código: browser → IndexedDB; servidor Node → arquivo; testes → memória (`--save-dir` para arquivo).
- Valor carregado é validado pelo schema; versão antiga passa pelas migrações em ordem; versão mais nova que o código é erro explícito.

## 12. Input, UI e assets (princípios; detalhes nas issues de implementação)

**Input** (`defineInput`, #14): o jogo lê ações (`jump`, `move`), nunca teclas. Tipos `button` (`pressed`, `released`, `down`), `axis` (`axis`), `vector2` (`vector`) e valores numéricos (`number`, `set`). O input é amostrado **uma vez por tick** e gravado por tick (é o que o replay reproduz). Ação com `local: true` nunca vai para a rede nem para o replay do servidor.

**UI** (#58): elementos são entidades com componentes `Ui*` e id estável (`btn-continue`). Cliques e mudanças viram eventos (`UiClicked { entity }`, `UiChanged { entity, value }`). Texto exibido fica no estado (`UiText.text`, ou `bind` + `text(ctx)` puros), então testes e agentes conferem a UI sem screenshot. Foco e navegação por teclado/gamepad são da engine.

**Assets** (#15): id lógico = caminho sob `assets/` sem extensão (`sprites/slime`, `audio/coin`). Configuração de import em `.meta.json` ao lado do arquivo (opcional). O build gera hash por asset no manifest. Id inexistente é erro de `vibe check`, com arquivo e linha.

## 13. Ordem do tick

```text
tick N
  1. amostra input do tick N (e emite eventos de input/UI)
  2. fixedUpdate  → listeners → comandos estruturais
  3. física (passo fixo; emite eventos de contato)
  4. postPhysics  → listeners → comandos estruturais
  5. update       → listeners → comandos estruturais
  6. troca de cena pendente; saves enfileirados; snapshot/replicação
por frame de render (só cliente)
  render → interpolação → desenhar
```

Headless executa 1–6 e pula `render`. Com `world.pause()`, os passos 2–4 são pulados.

## 14. Snapshot, observe e hash

```ts
interface Observation {
  frame: number;          // número do tick de simulação (não é frame de render)
  simTimeMs: number;
  entities: Record<string, Record<string, unknown>>;   // id → componente → dados
  resources: Record<string, unknown>;                   // id → inspect()
  events: Array<{ frame: number; name: string; payload: unknown }>;
}
```

- `observe({ entityIds, components, sinceFrame })` filtra para caber no orçamento de payload do MCP.
- **Hash de estado:** FNV-1a de um JSON canônico (entidades em ordem de spawn, campos na ordem do schema, resources por `serialize` ou `inspect`). É o mesmo método provado nos spikes (ADR-0006).
- O log de eventos guarda uma janela de ticks (padrão 600, configurável). O `World` atual guarda tudo; isso muda em #12.

## 15. Determinismo e o que `vibe check` acusa

- Proibido em código de simulação (systems fora de `render`, listeners, ops, prefabs, `setup`): `Math.random`, `Date.now`, `performance.now`, `new Date()`, timers (`setTimeout`), `fetch` e `await`. Use `ctx.random`, `ctx.time` e eventos.
- Iteração sempre em ordem estável (spawn, inserção). Nada de depender da ordem de `Object.keys` de objetos com chaves numéricas.
- Float é permitido: a reprodutibilidade é medida, não presumida (ADR-0006, #7).
- Testes podem alterar estado diretamente pelo harness (`game.entity(id).patch(...)`); a alteração vai para o trace como `test.patch`.

## 16. Implementado até agora (2026-11-30)

`@vibe-engine/core` (`packages/core/src/`), coberto por testes em `packages/core/test/`:

- **Schema e componentes (#12):** `t.*` completo (`number`, `int`, `boolean`, `string`, `enum`, `vec2`, `vec3`, `quat`, `color`, `entity`, `array`, `record`, `object`, `optional`) e `defineComponent(id, campos, opções)`, com tipo inferido, defaults copiados por instância, validação com caminho (`Player.speed: expected >= 0, got -1`) e opções `net`/`visibility` guardadas.
- **World e systems (#12):**
  - `new World({ tickRate, seed })`;
  - `spawn(id, componentes, { hidden })`, `despawn`, `exists`, `entity(id)`, `query(...componentes)` em ordem de spawn;
  - `EntityRef`: `read`, `write`, `has`, `add`, `remove`, `child`, `spawnChild`, `show`, `hide`, `visible`;
  - `defineSystem(id, { stage, query, optional, after, before, every, net, update })`, `addSystems`, `getSchedule`;
  - stages `fixedUpdate` → `postPhysics` → `update`, ordem por lista + `after`/`before` (ciclo e referência inexistente são erro);
  - comandos estruturais aplicados no fim do stage, filhos saindo com o pai;
  - `every` por ticks ou segundos;
  - `pause()`/`resume()`;
  - `ctx.time` (`tick`, `dt`, `elapsed`, `sinceLastRun`) e `ctx.random` com seed por sessão + system + tick;
  - `observe({ entityIds, components })` e `hash()` (FNV-1a do JSON canônico).
- **Eventos e listeners (#54):**
  - `defineEvent<P>(id)`; `reads: [...]` no system e `events.read(E)`, que devolve os payloads desde a execução anterior daquele system (cursor próprio, funciona com `every`);
  - `emit` valida que o payload é JSON puro;
  - `defineListener(id, on => ...)` com `world.addListeners([...])`: roda no fim do stage, antes dos comandos estruturais, em ordem fixa. Eventos emitidos por listeners são tratados na mesma passada, e cadeia acima de 8 é erro;
  - `observe({ sinceFrame })` traz `events` com `frame`, `name`, `payload`, `by` (quem emitiu) e `heardBy` (quem ouviu);
  - janela de retenção (`eventRetentionTicks`, padrão 600), mas evento ainda não lido por algum system nunca sai;
  - o hash continua só de estado: eventos não entram.
- **Cenas, prefabs e estados (#13):**
  - `definePrefab(id, params => componentes | { components, children })` devolve um array de componentes (dá para compor com `...`), com os filhos e a origem (`prefab: { id, params }`) anexados. Os filhos viram `pai/nome` no spawn;
  - `defineScene({ systems, listeners, next, setup })` e `new World({ scenes: { 'level-1': ... } })`. Num projeto, a CLI monta esse mapa pela descoberta (#57): o id é o nome do arquivo;
  - `await world.start(id, params)` roda o `setup`, que pode ser async, antes do primeiro tick;
  - `ctx.scene` (`id`, `next`, `params`, `go(id, { params, delay })`, `restart({ delay })`): a troca acontece no fim do tick e destrói entidades, estados, systems e listeners da cena anterior. Duas trocas no mesmo tick é erro. Se o `setup` da nova cena for async, `step` exige `await world.ready()`, e uma falha nele trava o world em vez de seguir com a cena pela metade;
  - `defineState(id, { onEnter, onExit })`, `ctx.state.enter/exit/active`: aplicados no fim do stage. `spawn(id, comps, { scope: Estado })` some quando o estado sai, e `when: [Estado]` no system faz ele só rodar com o estado ativo;
  - snapshot e hash passam a incluir `scene` e `states`;
  - erros de cena citam a cena e o arquivo; id duplicado aponta a linha do `spawn` (`(at test/scene.test.ts:96)`).
- **Input (#14):**
  - `defineInput({ ação: { type: 'button' | 'axis' | 'vector2' | 'number', ...bindings, local? } })` e `new World({ input })`;
  - amostrado uma vez por tick, antes dos stages (inclusive pausado);
  - `ctx.input` (jogador local, `LOCAL_PLAYER = 'local'`) e `ctx.inputOf(id)`, com `down`, `pressed`, `released`, `axis`, `vector`, `number`;
  - escrita por `world.input.set(ação, valor, jogador?)` e `press` (fica `down` por exatamente um tick);
  - valores validados e recortados (eixos em [-1, 1], `number` em `min`/`max`);
  - `world.input.recorded()` grava só as mudanças por tick, sem ações `local`, e `world.input.schedule(gravação)` reproduz: o replay dá o mesmo hash e os mesmos eventos;
  - os bindings de teclado e gamepad ficam guardados no mapa: quem os lê é o runtime de browser (#18/#27).
- **Física 2D (#18, parte A):** `world.setPhysics(passo)` roda o adapter entre `fixedUpdate` e `postPhysics`. Os eventos de contato passam pelos listeners e os comandos são aplicados no fim, como num stage. Pacote `@vibe-engine/2d` (`packages/2d`):
  - componentes `Transform2D` (px, rad, y para baixo), `RigidBody2D` (`dynamic`/`kinematic`/`fixed`, `velocity` em px/s, `lockRotation`, `ccd`), `Collider2D` (`box`/`circle`/`capsule`, `trigger`, atrito...) e a tag `Grounded`, posta e tirada pela física;
  - eventos `physics.trigger-enter/exit` e `physics.collision-enter/exit` (com `normal`), mais `pairWith(world, hit, Componente)`;
  - `await createPhysics2D({ gravity, pixelsPerMeter })`, com Rapier deterministic 0.21: sincroniza em ordem de spawn, detecta teletransporte (escrever `Transform2D`), recria o corpo se a forma ou o tipo mudar, ordena os contatos de forma estável. Atrito combina pelo mínimo: `friction: 0` desliza em qualquer parede. Mesmo seed + input = mesmo hash (testado).
- **Render e browser 2D (#18, parte B):**
  - `Sprite` (`asset` ou retângulo `color`, `anchor`, `flipX`, `alpha`, `layer`) e `Camera2D` (`follow`, `zoom`, `offset`, `bounds`) ficam em `@vibe-engine/2d`, sem Pixi: systems escrevem neles no headless;
  - `@vibe-engine/renderer-2d`: `createRenderer2D({ parent, width, height, assets, pixelPerfect })` com Pixi 8.23. Só lê o world;
  - `@vibe-engine/web`: `startGame(world, { renderer, keyboard, expose })`, com loop de tick fixo por acumulador (no máximo 5 ticks por frame), teclado e mouse → ações pelos bindings do `defineInput` (`actionsFromKeys`, testado) e erro visível na página quando o world envenena. Bindings: `keyboard`, `mouse: ['left' | 'middle' | 'right']` em botões e `pointer: { from: 'player' }` em `vector2` (direção unitária da entidade até o mouse, em coordenadas de mundo, pelo `renderer.screenToWorld`, arredondada em 2 casas e gravada como qualquer input). Um toque mais curto que um tick vira `press`, para não se perder entre dois ticks;
  - o template `templates/platformer-2d` (`pnpm dev` na pasta) foi verificado no Chrome: andar, pegar moeda e pular pelo teclado.
  - Limite atual: um `Collider2D` por entidade (os exemplos usam dois no slime; ajustar no template, #19).
- **World envenenado (#85):** exceção em system, listener ou troca de cena marca o world (`world.poisoned`); o `step` seguinte falha com `world-poisoned: ...` em vez de seguir com estado pela metade. `observe` continua funcionando, e `start` de uma cena limpa o estado.
- **CLI `vibe` (#28, #84):** pacote `@vibe-engine/cli` (`packages/cli`, bin `vibe`; no repositório, `pnpm vibe ...`):
  - registro único de comandos: cada comando declara flags, campos de saída e a lista fechada de códigos de erro. `vibe help --tree --json` e `vibe help <comando> --json` saem do registro (o MCP, #41, vai sair dele também);
  - `vibe run --headless [--entry f] [--scene id] [--frames N] [--seed S] [--inputs f] [--entities a,b] [--components A,B] [--json]` roda a cena no Node e devolve `runId`, `scene`, `seed`, `frames`, `simTimeMs`, `hash`, contagem de `events`, `entities` e `metrics.tickMs` (p50/p95/max). `--inputs` aceita o formato de `world.input.recorded()`;
  - toda saída `--json` traz `"schema": "vibe.cli/1"`; erros saem como `{ error: { code, message, expected?, detail?, hint?, source? } }`, exit 1 (erro do comando) ou 2 (uso errado). Exceção em system aponta o arquivo do jogo (`source: "src/systems/x.ts:20"`);
  - `vibe info [--component X] [--json]`: cenas (id, arquivo, systems, listeners, next), componentes com schema (`kind`, `default`, `doc`), eventos, saves, resources e input;
  - `world.sceneIds` lista as cenas.
- **Projeto e descoberta (#57):** `defineConfig({ name, dimension, tickRate, startScene, input, render, physics, agent })` valida as chaves. A CLI lê o `vibe.config.ts` da pasta atual e importa `src/**` em ordem alfabética:
  - `*.scene.ts` (`export default defineScene`, id = nome do arquivo), `*.component.ts`, `*.events.ts`, `*.save.ts` e `*.resource.ts` são registrados sem import; o resto só existe se uma cena importar;
  - id duplicado entre arquivos é erro `duplicate-id` com os dois arquivos (reexportar o mesmo objeto não conta);
  - física: ligada por padrão com o adapter da dimensão (`@vibe-engine/2d` resolvido a partir do projeto), `physics: false` desliga; 3D dá erro até a #23;
  - o template 2D (`templates/platformer-2d`) é um projeto assim: `pnpm vibe info` e `pnpm vibe run` nessa pasta. No browser, o `vibe dev` monta tudo (#27).
- **Template 2D e smoke test (#19, #20):** `templates/platformer-2d` (workspace `@vibe-engine/template-platformer-2d`) é o jogo que o `create` (#26) vai copiar: duas fases em mapa ASCII, arte Kenney Pixel Platformer (CC0), player com animação por frames, inimigos que patrulham (pisar derrota, encostar machuca), espinhos, buracos, três vidas com invulnerabilidade, bandeira que leva à fase 2 (vidas e moedas passam por `params` da cena), game over. Pistola que mira no mouse (ação `aim` com binding `pointer`, `fire` no botão esquerdo ou J) e balas cinemáticas; inimigo com 2 de vida. Game feel do movimento em `player.controller`: aceleração no chão e no ar, coyote time, jump buffer, pulo variável e queda mais pesada, cada um com teste (shake, hit-stop e squash na #100). `pnpm dev` abre no browser com HUD em HTML; `pnpm test` roda 16 testes headless de cada regra, replay incluso. No renderer: textura com filtro `nearest` em `pixelPerfect` e troca de `asset` sem recriar a view. Testes de jogo abrem a cena com `openScene(root, { scene, seed })` de `@vibe-engine/cli`, o mesmo caminho do `vibe run`.
- **Assets (#15):**
  - id lógico = caminho sob `assets/` sem extensão (`assets/sprites/coin.png` → `'sprites/coin'`); `assetIdOf`, `assetKindOf` e `assetUrls` (lista do bundler → `{ id: url }`) em `@vibe-engine/core`;
  - `t.asset(kind)` no schema (`image`, `model`, `audio`, `font`, `data`, `tilemap`); `Sprite.asset` usa `t.asset('image')`;
  - `new World({ assets: { id: kind } })`: referência a asset inexistente ou de outro tipo falha no `spawn` (com arquivo e linha), no `add` e na escrita de system, com sugestão (`did you mean 'sprites/coin'?`). Vale no headless: um typo quebra o `vibe run` e os testes, não só o browser. Sem catálogo, nada é conferido;
  - a CLI monta o catálogo de `assets/`: assinatura de PNG, JPEG, WebP e GLB (magic, versão 2, tamanho do header), JSON de glTF/dados/tilemaps, hash sha256 (12 hex), dimensões de PNG. Erros `asset-invalid` e `duplicate-id` (mesmo id com extensões diferentes) com o arquivo;
  - `vibe assets [--kind K]` lista o catálogo; `vibe check` carrega o projeto e roda `setup` + 1 tick de cada cena, juntando todos os problemas em `check-failed` (`detail.problems`, cada um com cena e `source`).
- **Spritesheet, tilemap e câmera (#60):**
  - `.meta.json` ao lado da imagem: `{ frame: { width, height, spacing?, margin? }, animations?: { nome: { frames, fps?, loop? } } }`. A CLI valida (grade cabe na imagem, frames dentro da folha) e o `vibe assets` mostra frames e animações. `sheetFrameCount`, `sheetFrameRect`, `sheetMetaProblem` e `assetMetas` em `@vibe-engine/core`;
  - `Sprite.frame` (frame fixo) e `Sprite.animation` (nome; trocar recomeça). O frame da animação é escolhido no render, pelo tick em que o nome mudou: visual, não altera o estado, e o nome é estado testável. `createRenderer2D({ meta })`;
  - `Tilemap({ tileset, tileWidth, tileHeight, width, height, layers: [{ name, tiles, collides, z }], version })`, origem no `Transform2D`. A física cria um corpo fixo cujo colisor é o **contorno** das áreas sólidas (`solidOutline`: polyline orientada, trechos retos unidos e cantos compartilhados, como o Composite Collider da Unity), então nada enrosca nas emendas entre tiles. Os triggers (balas) enxergam um preenchimento em caixas por trecho (`solidRuns`), porque segmento não tem espessura. Grupos de colisão separam os dois. Com `version` mudando, só os chunks de 32×32 tiles com tiles diferentes são recriados (na física e no render; ver **Cenário destrutível**); contatos citam a entidade do tilemap. `tileAt` e `tilemapFromTiled(json, { tileset, collides })` (Tiled JSON com camadas CSV);
  - `Camera2D.deadzone` (meia-largura/altura em px): o alvo anda livre dentro dela;
  - o template usa as folhas do pack (`sprites/tiles`, `sprites/characters`) e um Tilemap por fase: a fase 1 caiu de ~300 entidades para 22. O `Flipbook` provisório saiu.
- **Áudio (#59):**
  - `ctx.audio.play(id, { volume, pitch, bus })` e `ctx.audio.music(id | null, { volume, fade })` em systems e listeners viram eventos `audio.played` / `audio.music` (testáveis headless, entram no replay e na contagem do `vibe run`). `defineScene({ music })` emite a troca no primeiro tick da cena. Id validado contra o catálogo (tipo `audio`), com sugestão por distância de edição (também nos diagnósticos de asset);
  - `createAudioPlayer({ assets, volumes })` em `@vibe-engine/web`: Web Audio, buses `sfx`/`music`/`ui` + `master`, crossfade de música, desbloqueio do autoplay no primeiro clique ou tecla (`startGame({ audio })`);
  - o template tem sons e música gerados por `scripts/gen-platformer-audio.ts` (síntese estilo sfxr, determinística) e um listener `audio.sfx` que mapeia eventos de gameplay para sons.
- **Juice (#100):**
  - `ctx.hitStop(ticks)` (systems e listeners): congela `fixedUpdate`, física e `postPhysics` pelos próximos N ticks; `update` continua. É simulação, então o replay reproduz. `world.hitStopLeft`;
  - `CameraShake` (`camera.shake`, `{ amount, seconds }`) em `@vibe-engine/2d`: o renderer anima a partir do evento (visual, não toca o estado; o evento fica no log);
  - `Camera2D.smoothing` (segundos) e `Camera2D.lookahead` (px na direção da velocidade do alvo);
  - interpolação entre ticks: `render(world, alpha)` desenha entre a posição do tick anterior e a do atual; `startGame` chama `renderer.beforeTick(world)` antes de cada `step` (com 2 ticks num frame, interpolar a partir do frame anterior tremia). Saltos grandes (teletransporte) não interpolam. **Regra para todo renderer (2D e o 3D da #22): a câmera avança por tick, no mesmo relógio do alvo, e é interpolada com o mesmo `alpha`.** Suavizar a câmera com o tempo do frame fazia o alvo seguido tremer (a distância alvo↔câmera ganhava ruído). `cameraStep` é puro (`renderer-2d/src/camera.ts`), com teste de regressão de frames irregulares. Em `pixelPerfect`, câmera e sprites ficam em posições inteiras da tela (sem linhas entre tiles);
  - template: squash & stretch no pulo e no pouso (`player.juice`, escala no Transform2D), listener `juice.feedback` (shake e hit-stop nos impactos), recoil da arma (coice visual + empurrão no player), knockback ao levar dano (para longe da fonte, com alguns ticks sem controle) e no inimigo ao levar tiro.
- **UI do jogo (#58):**
  - componentes no core: `UiAnchor` (9 cantos, margem, offset), `UiStack` (coluna/linha, gap, padding, fundo), `UiText`, `UiButton`, `UiImage` (asset/frame de folha), `UiFocus` (painel que prende o foco) e a tag `UiFocused`; filhos são `painel/nome` (prefab com `children`); `hidden` do pai esconde os filhos;
  - `world.ui.click(id)`, `navigate('next' | 'prev')`, `confirm()`, `focused()`, `buttons()`: entram no começo do tick seguinte (antes dos stages, também com o jogo pausado), viram `ui.clicked` e são gravados (`ui.recorded()` / `ui.schedule()`); replay dá o mesmo estado. O foco entra no primeiro botão do painel com foco aberto (o último aberto manda), pulando escondidos e desabilitados;
  - `bindText(id, { entidade: (world) => texto })`: system que mantém textos em dia com o estado (escreve só quando muda);
  - `createUiOverlay({ parent, world, assets, meta })` em `@vibe-engine/web`: DOM por cima do canvas, `<button>` de verdade, setas/WASD + Enter/Espaço com painel de foco aberto (o jogo não recebe essas teclas); clique no botão não vira tiro;
  - o template ganhou menu principal (cena `main-menu`), HUD da engine (corações, moedas, fase), faixa de status e menu de pausa (Esc/P).
- **Estilo da UI (#134):**
  - tema em `vibe.config.ts` → `ui: { font, color, styles }`. `styles` são estilos nomeados, como classes CSS, com variantes `hover`, `pressed`, `focused` e `disabled`. Todo botão usa `button` e todo texto usa `text`, mesclados com o padrão da engine (o visual monocromático de antes). Os outros estilos entram com `UiStyle({ use: 'panel title' })`, que aceita vários nomes separados por espaço;
  - propriedades: `font` (id de fonte em `assets/` ou família CSS), `size`, `weight`, `color`, `background`, `border`, `radius`, `padding`, `shadow`, `opacity`, `minWidth`, `letterSpacing`, `uppercase`, `textAlign`, `skin` + `skinScale` (9-slice), `scale`, `enter` (`fade`/`pop`/`rise` ao aparecer) e `transition` (ms entre estados). `defineConfig` valida chaves e valores;
  - skins 9-slice: imagem em `assets/` com `{ "slice": n | [topo, direita, baixo, esquerda] }` no `.meta.json`. O overlay desenha com `border-image` pixelado. Um estado com skin herda o `skinScale` da base. Uma skin no lugar do padrão tira o fundo e a borda padrão em todos os estados;
  - fontes: `assets/**/*.woff2|ttf` (assinatura conferida) viram `FontFace` no browser;
  - `vibe check` acusa (`asset-missing`) skin sem `slice` ou inexistente e fonte com cara de id que não existe;
  - `UiText.size` 0 e `UiText.color` null passam a querer dizer "do tema". `UiStack` ganhou `align: 'stretch'`;
  - diferença da proposta da issue: não há `UiTween` nem estilo inline por elemento. As transições são propriedades do estilo, e o ajuste por elemento continua nos campos de `UiText`/`UiStack`, ou num estilo nomeado;
  - os templates platformer e shooter usam skins em pixel art geradas por script (botão com 4 estados e painel) e foram verificados no Chrome: menu, HUD, pausa, lobby e HUD da sala.
  - fontes da Kenney (CC0): Kenney Pixel no platformer e no shooter, Kenney Future no arena-3d. O arena-3d também usa o painel cinza do Kenney UI Pack em 9-slice. A skin só sai pixelada com `skinScale` inteiro ≥ 2; com 1 ou escala fracionária, fica suave. Texto vazio não mostra o fundo nem a skin do estilo. A fonte por asset foi verificada no Chrome.
- **Resources (#55):** `defineResource('Economy', { create(params), ops: { nome: (state, ...args) => void }, inspect, serialize? })`. `ctx.resource(R)` / `world.resource(R)` cria no primeiro acesso (no `setup`, `resource(R, params)`); leitura livre pelo handle, escrita direta no handle é erro, mudança só por `handle.ops.nome(...)`, que emite `resource.op` `{ resource, op, args }` (args JSON). `observe().resources` traz `inspect`; o hash usa `serialize ?? inspect`. Trocar de cena descarta os resources. Mutação aninhada sem op não é detectada (regra do RFC). Ainda sem `undo` e `queries`.
- **Saves (#56):** `defineSave('progress', { version, schema, migrations: { 2: (v1) => v2 } })` (exige migração para cada versão acima de 1). `ctx.saves` / `world.saves` / `setup({ saves })`: `load(Save, slot = 'default')`, `save`, `update(Save, slot, fn)`, `exists`, `reset`, `list`; síncronos (cache), com a gravação no store depois do tick e o evento `save.written`. Carregar aplica migrações e valida; JSON inválido, versão futura ou schema errado → defaults + `save.corrupted` (sem exceção; fora de um tick, o evento sai no começo do próximo). Stores: `memorySaveStore` (padrão: testes e headless), `fileSaveStore(dir)` em `@vibe-engine/cli` (`vibe run --save-dir`), `indexedDbSaveStore(name)` em `@vibe-engine/web`.
- **Mapas em texto (#111):** `defineMap(id, { legend, rows | layers, needsBelow?, exactly? })` no core, igual para 2D e 3D (`layers` = camadas de baixo para cima). Valida na definição com linha, coluna e arquivo (caractere desconhecido, linhas desiguais, objeto sem chão embaixo, contagem errada). Consultas: `at`, `kind`, `is`, `cells(nome | caracteres)`, `runs` (trechos contínuos), `neighbors`, `toString()` com régua. No 2D, `tilemapFromGrid(map, { tileset, tileWidth, layers: { nome: { match, tiles, collides } } })` com `tiles` fixo, por nome ou autotile (`edges`, `autotile({ alone, top, middle, bottom })`), mais `cellCenter` e `standingY`. A CLI descobre `*.map.ts` (`export default defineMap(...)`): `vibe map show <id>` (régua de coordenadas, para agentes) e `vibe map check`. O template usa `src/maps/level-*.map.ts` com legenda compartilhada. O conversor 3D chega com o adapter 3D.
- **Partículas 2D (#83):** visuais, com o pedido no log. `emit(ParticleBurst, { x, y, preset, config?, angle? })` para rajadas e o componente `ParticleEmitter2D({ preset, rate, active, offset, layer })` para emissores contínuos. Presets `dust`, `sparks`, `coin`, `explosion`, `smoke`; `ParticleConfig` (count, lifetime, speed, angle, gravity, drag, size, color, alpha, spread) ajusta qualquer um. O renderer simula na CPU com seed (`spawnParticles`/`stepParticles` puros, testados): a mesma rajada sai igual. Template: poeira no pulo/pouso, faíscas no cano, no impacto e no acerto, brilho na moeda, explosão ao derrotar inimigo (listener `effects.particles`). Rastros e feixes ficam para depois (P2).
- **3D (#22, #23, #24):** pacote `@vibe-engine/3d` (headless): `Transform3D` (metros, y para cima, quaternion), `RigidBody3D`, `Collider3D.box/sphere/capsule`, `Grounded3D`, `Mesh` (primitivas + material), `Model` (GLB), `Animator`, `Camera3D`, `Light3D`, `BlockGrid` (o Tilemap do 3D, com `blockRuns`), eventos de contato com os mesmos ids do 2D e `createPhysics3D` (Rapier 3D deterministic, `castRay` para `Grounded3D`). `blockGridFromMap(map, { blocks })`, `cellCenter3D(map, cell)` e `standingY3D`: o mapa se lê como vista de cima com a câmera embaixo (primeira linha = longe, +z). `@vibe-engine/renderer-3d` (Babylon 9.38, imports profundos): primitivas, GLB (`LoadAssetContainerAsync` + `instantiateModelsToScene`), `BlockGrid` com thin instances, luzes com sombra, câmera por tick interpolada com o alvo (`camera3Step`), clipes de GLB com blending, `screenToWorld` num plano horizontal. A CLI cria a física 3D quando `dimension: '3d'`. Template `templates/arena-3d` com 6 testes headless e verificado no Chrome. Personagem animado (#81): GLB da Kenney (Blocky Characters, CC0) com textura embutida, `Animator` com `idle`/`walk`/`sprint` testado em estado e verificado no Chrome; o renderer mantém os nomes originais dos clipes e compõe escala/offset com o `__root__` do glTF (sobrescrever espelhava o modelo). Todo GLB do jogo precisa ser autocontido (texturas embutidas): o bundler renomeia arquivos e quebraria URIs relativas.
- **create, dev e build (#26, #27, #29):** `vibe create <nome> --template platformer-2d|arena-3d` copia o template (sem `node_modules`/`dist`), troca o nome no `package.json` e no `vibe.config.ts` e aponta os pacotes da engine com `link:` para o checkout (até a publicação no npm; aí viram versões e o `npm create vibe-engine` chama o mesmo código). `vibe dev` sobe o Vite com o plugin `vibePlugin` (`@vibe-engine/cli`): sem `index.html` no projeto, gera a página e a entrada (`/@vibe/entry.ts`) a partir do `vibe.config.ts` e da descoberta (`*.scene.ts`, input, assets por `import.meta.glob`), escolhe física e renderer pela `dimension` e chama `bootGame` (`@vibe-engine/web`: World, IndexedDB, áudio com `config.audio.volumes`, overlay de UI, `startGame`). Mudou um arquivo do projeto: recarrega a página inteira (sessão nova, seed 1, tick 0) e avisa no terminal e no console; não há HMR de estado. `vibe build` usa o mesmo plugin e gera `dist/` com caminhos relativos (`base: './'`), verificado servindo a pasta com um servidor estático qualquer. Os templates não têm mais `main.ts` nem `index.html`; um `index.html` próprio na raiz ainda manda, para quem precisar.
- **Fronteira client/server/shared (#16):** o papel vem do caminho (`client/` ou `*.client.ts`, `server/` ou `*.server.ts`, o resto é shared). `vibe check` confere cada import direto e reporta `boundary-violation` com arquivo e linha: shared não importa client, server, pacotes de browser (`@vibe-engine/web`, renderers, Pixi, Babylon) nem módulos do Node, e não usa globais do browser; client e server não se importam. `import type` é livre. Um teste garante o mesmo para `packages/core`, `2d` e `3d` (headless).
- **Estado de rede (#46):** `world.netState()`, `world.restoreNetState()`, `world.inject()` e `world.input.sampled()`, usados pelo `@vibe-engine/net` (ver `multiplayer-netcode.md` §Implementado). `defineComponent` registra o componente por id para o cliente reconstruir entidades que vêm do servidor.
- **Multiplayer no browser (#46):** `vibe serve`, `vibe dev` com servidor, `world.localPlayer`, componentes `net: 'local'` (câmera e UI) e o template `shooter-2d-pvp` (ver `multiplayer-netcode.md`).
- **Consultas instantâneas e lag compensation (#46, parte 8):** `raycast`/`overlap` no 2D e `raycast3D`/`overlap3D` no 3D, lendo o ECS (ver `multiplayer-netcode.md` §Parte 8). O core tem `world.hitAuthority`, `resolveHits` e `seenOffset`. `world.visualOffsets` agora diminui no cliente de rede, por tick, e não no renderer.
- **Cenário destrutível 2D (#121):**
  - `destroyTiles(mapa, { x, y, radius, layers? }, emit?)` em `@vibe-engine/2d`, chamado num system com a entidade do tilemap: remove os tiles cujo centro está a até `radius` px de (x, y) (coordenadas do mundo), incrementa `version` e, com `emit`, emite `TilesDestroyed` (`tiles.destroyed`, `{ map, x, y, radius, cells: [{ x, y, layer, frame }] }`) para partículas, som e testes. Devolve as células.
  - indestrutível é por camada: `Tilemap.indestructible` (nomes de camadas, default `[]`); em `tilemapFromGrid`, `indestructible: true` na camada. No mapa de texto, um caractere da legenda vira uma camada própria (`'%': 'bedrock'`).
  - física: colliders por chunk de 32×32 tiles (contorno + caixas). Ao mudar `version`, a física compara a máscara sólida nova com a anterior e recria só os chunks tocados (e o vizinho quando a borda dele depende da célula). O contorno de cada chunk enxerga os vizinhos, então juntar os chunks dá o contorno do mapa, sem bordas falsas nas divisas (andar ou deslizar de um chunk para outro não enrosca: teste). Contatos com o tilemap contam por par de entidades: vários colliders do mapa são um contato só (sem `CollisionEnter`/`Exit` repetido ao trocar de chunk ou quando o chunk embaixo é recriado).
  - render: um container por chunk e camada; mudar tiles redesenha só os chunks com tiles diferentes.
  - medido (`node packages/2d/test/bench-destroy-tiles.ts [largura] [altura]`, só física, macOS de desenvolvimento, mediana de 60 ticks, uma explosão de raio 3 tiles por tick):

    | mapa | antes (mapa inteiro) | depois (chunks) | tick sem explosão antes → depois |
    |---|---|---|---|
    | 400×100 | 2,6 ms (p95 5,6) | 0,41 ms (p95 0,82) | 0,04 → 0,08 ms |
    | 1000×200 | 10,2 ms (p95 18) | 1,3 ms (p95 2,2) | 0,09 → 0,32 ms |

    O tick parado ficou um pouco mais caro (mais colliders estáticos no Rapier); chunks de 16 custavam 0,51 ms parado no 1000×200, por isso 32.
  - rede: a explosão roda nos dois lados (predição); as células viajam no delta como folhas (`deep`, ver `multiplayer-netcode.md`).
  - limites: o autotile dos vizinhos não é refeito (a borda do buraco fica com o frame antigo); destruição por pixel/máscara (estilo Worms) ficou para depois.
  - template `shooter-2d-pvp`: bazuca (Q cicla pistola → rifle → bazuca) com foguete simulado (`rocket-<player>-<n>`), explosão que abre buraco, fere em área com `overlap` sem `by` e tem partículas e som num listener; a borda e o fundo do mapa são rocha (`%`). Depois saiu do template (que ficou genérico: pistola ↔ rifle + faca); o demo da bazuca vive no repositório do jogo da jam. `destroyTiles` segue na engine com os próprios testes.
- **Shaders, materiais e pós-processamento (#125, ADR-0010 Proposta):**
  - `defineShader(id, { kind?: 'filter' | 'mesh', fragment, vertex?, uniforms, padding? })` no core, em `src/**/*.shader.ts` (descoberto pela CLI e pelo `import.meta.glob` do browser). GLSL ES 3.0: o jogo escreve só `void main()` e escreve em `finalColor`; a engine põe versão, precisão, entradas do alvo e declara os uniforms a partir do `t.*` (`t.number` → float, `t.int` → int, `t.color` → vec4, `t.vec2`, `t.vec3`). `time` (segundos de simulação: `frame × dt`) vem sempre. `defineShader` recusa tipo de uniform não suportado, nome reservado, `#version` e `vertex` em filtro;
  - componentes: `SpriteShader({ shader, uniforms })` (`@vibe-engine/2d`, filtro do Pixi por sprite), `PostEffect({ shader, uniforms, order })` (core; cada entidade visível é uma passada na tela, em ordem de `order` e id, no 2D e no 3D), `MeshShader({ shader, uniforms })` (`@vibe-engine/3d`, `ShaderMaterial` do Babylon em `Mesh` ou `Model`). `Mesh.material`: `standard` | `unlit` | `toon`; `Model.material`: `''` (do arquivo) | `unlit` | `toon`, que trocam todas as submalhas usando a cor e a textura de cada uma (o vertex aplica o esqueleto, então GLB animado continua animado);
  - os uniforms são estado do componente, escritos por systems (`e.write(SpriteShader).uniforms.amount = hit / 10`): aparecem no `observe`, no `netState` e nos testes. O renderer só lê;
  - presets (`SHADER_PRESETS`): filtros `flash`, `outline`, `dissolve`, `palette`, `crt`, `bloom`, `shockwave` (só 2D: centro em px do mundo) e `vignette`; superfície `toon`. Cores padrão sóbrias. O mesmo filtro roda no Pixi e no pós-processamento do Babylon;
  - erro de compilação com arquivo e linha: o renderer compila antes no WebGL2 (`compileGlsl`) e `mapShaderLog` troca `ERROR: 0:14:` por `src/fx/water.shader.ts:7:` (acha o template literal no texto do arquivo com `shaderSourceLine`). Shaders do projeto compilam ao abrir o jogo; presets no primeiro uso;
  - `vibe check` acusa `shader-missing` (id inexistente, com sugestão) e `shader-invalid` (tipo errado, uniform não declarado ou inválido, `time` escrito pelo jogo). Shader com id de preset é `duplicate-id`;
  - templates: platformer com clarão branco de dano no player e de tiro nos inimigos (`flash`) e onda de choque ao derrotar inimigo (entidade `shockwave-*` com `PostEffect` que `effects.shockwave` expande e remove); arena-3d com material toon no personagem e nas moedas e vinheta leve;
  - diferenças da issue: não há `defineMaterial` (material é `Mesh.material`/`Model.material`, e o shader próprio entra com `MeshShader`); não há `render.post` no config (pós-processamento é entidade, para ligar e animar por system); o código do shader fica no `.ts`, não em `assets/shaders/`. Shader de superfície não recebe sombra. Visual **não verificado no browser** nesta entrega.
- **Erros apontam o culpado:** escrita inválida (`system 'combat.damage' wrote invalid Health on 'player': ...`), exceção dentro de system (com stage e tick), `async update` recusado na definição.
- **Áudio posicional (#119):**
  - `ctx.audio.play(id, { at })`: `at` é id de entidade (resolvido na hora para a posição do `Transform2D` em px ou do `Transform3D` em metros, `entityPosition` no core) ou ponto `{ x, y, z? }`. O evento `audio.played` leva `at` já como ponto, então se basta no replay, nos testes headless e na rede: o tiro de outro jogador chega pelo feed com a posição do servidor. Entidade que já não existe toca global; entidade sem transform é erro. Sem `at`, global como antes. O `createEventFeed` deixa `at` fora da chave de deduplicação (a posição do servidor difere por frações da prevista e o som tocaria duas vezes);
  - componente `AudioSource({ sound, volume, pitch, bus, playing })` no core: loop preso à entidade, tocando enquanto ela existe e `playing` é true. O estado é o componente (assert headless em `playing`); o player do browser segue o transform a cada frame;
  - runtime web: o renderer informa o ouvinte (`WebRenderer.listener()`): o 2D devolve o centro da vista do último frame (sem tremor) e a meia largura visível, o 3D a posição e a direção da câmera. 2D = `StereoPannerNode` (borda da tela = lado cheio) + ganho pela distância; 3D = `PannerNode` HRTF com o ouvinte na câmera. O z é invertido na passagem (Babylon é mão esquerda, Web Audio mão direita). Sons únicos ficam onde começaram; loops acompanham. Sem ouvinte, global;
  - distâncias em `vibe.config.ts` → `audio: { refDistance, maxDistance, rolloff }` (curva `inverse` do PannerNode, igual no 2D; padrões 300/2000/1 px e 5/60/1 m, `SPATIAL_DEFAULTS`). `defineConfig` agora valida a chave `audio` inteira (volumes também). A matemática pura (`distanceGain`, `spatial2D`, `toWebAudio`) fica em `packages/web/src/spatial.ts`, com testes;
  - templates: no `arena-3d` a moeda pega toca `audio/coin` na posição dela (som copiado do platformer); no `shooter-2d-pvp` pulo, tiros, golpe, troca de arma, acerto e morte saem de onde aconteceram;
  - ainda não: oclusão, efeito Doppler, reverb, um ouvinte por jogador em tela dividida, pausar loops com `world.pause()`. Não verificado no browser por agente (falta playtest com fone).
- **Nomes de jogador: campo de texto e rótulo no mundo:**
  - `UiInput({ value, placeholder, maxLength, disabled })` no core (`net: 'local'`): o texto digitado é estado. `world.ui.type(id, texto)` manda o texto **inteiro** (não um pedaço), limpo de caracteres de controle e cortado em `maxLength` (unidades UTF-16, como o HTML e o `t.string`, sem partir emoji; `cleanText`); cada mudança vira `ui.changed` (`UiChanged { entity, value }`). `world.ui.submit(id)` (Enter) vira `ui.submitted` (`UiSubmitted { entity, value }`), e `confirm()` com o campo focado também. `world.ui.focus(id)` põe o foco num botão ou campo. Campos entram na navegação de foco junto com os botões (`ui.buttons()` lista os dois), e os comandos são gravados para o replay como os outros;
  - overlay web: o campo é um `<input>`; cada digitação chama `world.ui.type`, o clique pede `ui.focus`, Enter envia, setas e Tab navegam, Esc solta o foco. Nenhuma tecla digitada chega ao jogo: `startGame` ignora teclas cujo alvo é um campo (`isTyping`) e solta as teclas que estavam apertadas; o atalho de navegação com WASD não age dentro do campo. O foco do DOM segue o do estado só quando ele muda (navegação); enquanto o campo está em uso, o texto da tela manda (o estado chega um tick depois). Estilo padrão `input` no tema (borda fina, foco com borda dupla por `shadow`);
  - `Label2D({ text, offset, size, color, background, owner })` em `@vibe-engine/2d` e `Label3D` (mesmos campos, `offset` em metros) em `@vibe-engine/3d`: texto que segue a entidade, como estado (sincronizado pela rede, testável headless). Os renderers desenham com a mesma interpolação e `visualOffsets` do sprite/malha, como texto DOM numa camada por cima do canvas com a classe `vibe-ui` (a fonte e a cor do tema valem sem configuração, e o texto fica nítido em escala inteira de pixel art). `size` é em px da tela (não escala com o zoom). No 2D o rótulo some junto com o sprite (`alpha` 0 ou entidade escondida); no 3D, atrás da câmera não aparece. `owner`: no cliente desse jogador, texto e placa trocam de cor (destaque discreto do próprio nome);
  - diferenças da proposta: `type` substitui o texto em vez de acrescentar (o DOM manda o valor inteiro, e o replay fica simples); não há cursor/seleção no estado. Visual **não verificado no browser** nesta entrega.
- **Testes de gameplay: `gameTest` e `vibe test` (#36):**
  - `gameTest(nome, async ({ game, t }) => ..., { root, timeout, skip, only })` em `@vibe-engine/cli/test`, sobre `node:test`. Acha o projeto subindo do arquivo de teste até o `vibe.config.ts` (`root` sobrescreve);
  - `game.start({ scene, seed, saves })` abre a cena pausada no tick 0 (padrão: `startScene`, seed 1). Nada anda sem `step(n)`, `until(pred, { maxFrames })` ou `input.hold(ação, valor, { frames } | { until, maxFrames })`, que solta no fim (`false`, `0` ou `[0, 0]`). Também `input.set`, `input.press`, `entity(id)`, `events(def | nome)` (todos desde o `start`, com `frame`, `name` e `payload`) e `world`;
  - a falha ganha na mensagem o tick, a cena, a seed, os últimos 5 inputs e os últimos 5 eventos. `until` que estoura diz de qual tick a qual tick andou;
  - `vibe test [filtro] [--name <regex>] [--json]` roda `tests/**/*.test.ts` (filtro = trecho do caminho), com um `run()` do `node:test` por arquivo (para saber o arquivo de cada teste) e no máximo `os.availableParallelism()` ao mesmo tempo. A saída traz `runId`, `files`, `passed`, `failed`, `skipped`, `durationMs` e cada teste com arquivo, nome, status, ms e erro. Falha sai com `tests-failed` e o relatório no `detail`; nenhum arquivo, com `no-tests`;
  - template: `templates/platformer-2d/tests/jump.test.ts` (altura v²/2g, pouso, pulo curto);
  - diferenças do rascunho (`runtime-control-protocol.md`): o import é `@vibe-engine/cli/test`, não `@vibe-engine/engine/test`; asserts com `node:assert`, sem `expect` próprio; os métodos são síncronos, exceto `start` (`await` continua funcionando); não há `game.track`, `overrides` no `start` nem `expectEntity`. Ainda não: `--render`, `--net`, `--perf`, `netTest`, `perfTest`, `run.json` (#39) e trace/replay (#37). `node:test` não roda `run()` aninhado dentro de um arquivo de teste, então quem testa o `vibe test` o chama em subprocesso.

**Ainda difere desta RFC (próximas issues):**
- `ctx` ainda não tem `local`, `metrics` nem `app`.
- O stage `render` é aceito na definição, mas ainda não roda: o runtime de browser só chama o renderer (que já interpola posições entre ticks).
- Não há `world.ensure`.
- `spawn` e `spawnChild` devolvem `void`, não `EntityRef`. Quando chamados dentro de um stage, a entidade só existe no fim dele.
- Input ainda não emite eventos (física e UI já emitem). Os hooks `onEnter`/`onExit` de estado não podem emitir.
- Cena ainda não tem `preload`: o renderer carrega todos os assets de imagem no início (suficiente para jogos pequenos). `.meta.json` ainda não é lido nem gerado, e o `vibe check` ainda não roda o typecheck. Carregar GLB fica com o renderer 3D (#22).
- A descoberta lista o id e o arquivo, mas ainda não a linha, nos erros de id duplicado. `render` e `agent` do config são validados por forma, mas ainda não são usados.
- Nome de animação inexistente só é pego no render (o headless não lê `.meta.json` de sprite). Tilemap: sem LDtk, sem mapa infinito do Tiled, sem tiles animados nem espelhados.
- `vibe run` ainda não grava artefatos em `.vibe/runs/` (recibos, P1) e não tem saída compacta por orçamento (`--detail`, P1).

## 17. Ficou para depois

- **Comportamento junto do componente** (açúcar que vira system com `query: [Componente]`): planejado logo depois do ECS básico, na #64. É aditivo e não quebra esta API.
- Rede: `net`, `visibility`, rooms, predição (RFC-004).
- Agent Runtime (RFC-002, #3) e protocolo do Runtime Controller / MCP (RFC-003, #4).
- Máquinas de estado (`*.fsm.ts`), animação, materiais e shaders: formatos no `engine-feature-map.md`, contrato quando a fase chegar.

## 18. O que mudou nos exemplos ao aceitar esta RFC

| Antes | Agora | Motivo |
|---|---|---|
| `defineSystem({ id: 'x', ... })` | `defineSystem('x', { ... })` | mesma assinatura de todos os `define*` |
| stage `postUpdate` | removido; `update` roda por tick, `render` por frame | separar lógica (tick) de visual (frame) |
| câmera e streaming de chunks em `update` | `render` | são visuais, rodam por frame |
| `time.seconds`, `time.sinceLastRun.seconds`, `dt` solto | `time.elapsed`, `time.sinceLastRun`, `time.dt` | um objeto, sempre em segundos |
| `world.flag`/`world.setFlag` | campo `finished` em `GameState` | estado só em componente |
| `scene.after({ seconds }, scene.next())` | `scene.go(id, { delay })`, `scene.restart({ delay })` | a forma antiga executava a troca na hora |
| `scene.nextId()` / `scene.next()` | `scene.next` (propriedade) | é dado da cena, não ação |
| `world.pause('gameplay')` | `world.pause()` | um único tipo de pausa de jogo |
| `entityBefore(id)` no listener | `world.entity(id)` | listeners rodam antes do despawn |
| `events.read` devolvendo `{ payload }` ou campos soltos | sempre o payload | uma forma só |
| `hit.pair(Player)` | `pairWith(world, hit, Player)` | payload de evento é JSON puro |
| `async update` + `await net.host(...)` | `net.host(...)` + eventos `NetReady`/`NetFailed` | systems são síncronos |
| `world.local().position3D()`, `game.me().position3D()` | `local.entity.read(Transform3D).position` | sem helpers inventados por componente |
| `@studio/*` nos docs de arquitetura | `@vibe-engine/*` | ADR-0008 |
