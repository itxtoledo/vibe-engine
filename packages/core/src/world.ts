/**
 * World headless (RFC-001 §4–§6, §13–§14). Só avança por `step()`: não tem
 * loop próprio. Loop em tempo real, sessões e pause de debug são do Runtime
 * Controller (Fase 2).
 */
import type { HitAuthority } from './hits.ts';
import { componentById, type ComponentDef, type ComponentInit } from './component.ts';
import { orderSystems, TICK_STAGES, type Stage, type SystemDef } from './system.ts';
import { fnv1a, systemRandom, type SeededRandom } from './random.ts';
import { jsonProblem, type EventDef, type ListenerDef } from './event.ts';
import { callSite, type SceneDef } from './scene.ts';
import { defineState, type StateDef } from './state.ts';
import type { PrefabOutput } from './prefab.ts';
import { assetRefs, type AssetKind } from './schema.ts';
import { AudioPlayed, MusicChanged, entityPosition, type AudioControl, type AudioPoint } from './audio.ts';
import { ResourceOp, resourceHandle, type ResourceDef } from './resource.ts';
import { SaveCorrupted, SaveWritten, encodeSave, memorySaveStore, readSave, saveKey, type SaveStore, type SavesApi } from './save.ts';
import { UiButton, UiFocused, UiInput, uiScope, uiStep, type UiCommand, type UiDirection } from './ui.ts';
import { InputBuffer, type InputChange, type InputDef, type InputSamples, type InputState, type InputValue } from './input.ts';

/** Jogador desta máquina enquanto não há rede (RFC-004). */
export const LOCAL_PLAYER = 'local';

type Delay = { seconds: number } | { ticks: number };

export interface SceneControl {
  readonly id: string | null;
  readonly next: string | null;
  readonly params: unknown;
  /** Troca de cena no fim do tick (ou depois de `delay`, contado em ticks de simulação). */
  go(id: string, opts?: { params?: unknown; delay?: Delay }): void;
  restart(opts?: { delay?: Delay }): void;
}

export interface StateControl {
  /** Aplicados no fim do stage, como spawn/despawn. */
  enter(state: StateDef): void;
  exit(state: StateDef): void;
  active(state: StateDef): boolean;
}

export type EntityId = string;

export interface EntityRef {
  readonly id: EntityId;
  readonly visible: boolean;
  has(c: ComponentDef<any>): boolean;
  read<T>(c: ComponentDef<T>): Readonly<T>;
  write<T>(c: ComponentDef<T>): T;
  add(init: ComponentInit<any>): void;
  remove(c: ComponentDef<any>): void;
  child(name: string): EntityRef;
  spawnChild(name: string, components: ComponentInit<any>[]): void;
  show(): void;
  hide(): void;
}

export interface ListenerContext {
  world: World;
  scene: SceneControl;
  state: StateControl;
  emit<P>(event: EventDef<P>, payload: P): void;
  audio: AudioControl;
  hitStop(ticks: number): void;
  resource<R extends ResourceDef<any, any, any>>(def: R): R['Handle'];
  saves: SavesApi;
  time: { tick: number; dt: number; elapsed: number };
  random: SeededRandom;
}

/**
 * Passo de física plugável (RFC-001 §13): roda entre fixedUpdate e postPhysics,
 * só no tick fixo, e pode emitir eventos (contatos) e fazer comandos estruturais.
 */
export interface PhysicsStep {
  readonly id: string;
  step(ctx: { world: World; dt: number; emit<P>(event: EventDef<P>, payload: P): void }): void;
}

export interface SystemContext {
  world: World;
  entities: EntityRef[];
  events: { read<P>(event: EventDef<P>): readonly P[] };
  emit<P>(event: EventDef<P>, payload: P): void;
  scene: SceneControl;
  state: StateControl;
  /** Input do jogador local (`world.localPlayer`). */
  input: InputState;
  /** Id do jogador deste processo: `'local'` em single-player; no cliente de rede, o id que o servidor deu (ex.: `'p2'`); no servidor, `'local'` (ninguém). */
  localPlayer: string;
  /** Input de um jogador específico (systems que rodam para vários jogadores). */
  inputOf(playerId: string): InputState;
  /** Som e música: viram eventos `audio.played` / `audio.music` (testáveis headless). */
  audio: AudioControl;
  /** Congela fixedUpdate, física e postPhysics pelos próximos N ticks (impacto). `update` continua. */
  hitStop(ticks: number): void;
  /** Resource da cena (criado no primeiro acesso). Lê livre; muda só por `.ops`. */
  resource<R extends ResourceDef<any, any, any>>(def: R): R['Handle'];
  saves: SavesApi;
  time: { tick: number; dt: number; elapsed: number; sinceLastRun: number };
  random: SeededRandom;
}

export interface EventRecord {
  frame: number;
  name: string;
  payload: unknown;
  /** Id do system ou listener que emitiu. */
  by: string;
  /** Listeners que trataram o evento, em ordem. */
  heardBy: string[];
}

/** Cadeia máxima evento → listener → evento (RFC-001 §7). Passar disso é quase sempre um loop. */
const MAX_EVENT_DEPTH = 8;

/** Entidade com algum componente `net: 'local'` (câmera, UI) não vai para a rede e não é sobrescrita por ela. */
const isLocal = (e: EntityData) => [...e.components.values()].some((c) => c.def.options.net === 'local');

/**
 * Estado de simulação completo para rede (RFC-004): o que o servidor manda e o
 * cliente restaura para reconciliar. JSON puro. O RNG não entra: é derivado de
 * seed + tick + system. Resources ainda não entram (#46).
 */
export interface NetState {
  frame: number;
  scene: string | null;
  states: string[];
  entities: Array<[EntityId, { hidden: boolean; scope: string | null; components: Record<string, unknown> }]>;
  inputs: InputSamples;
  frozenUntil: number;
  paused: boolean;
}

export interface Observation {
  /** Número do tick de simulação (não é frame de render). */
  frame: number;
  simTimeMs: number;
  scene: string | null;
  /** Estados ativos, em ordem de entrada. */
  states: string[];
  entities: Record<EntityId, Record<string, unknown>>;
  hidden: EntityId[];
  /** Resources da cena: id → `inspect()`. */
  resources: Record<string, unknown>;
  /** Eventos na janela de retenção, a partir de `sinceFrame`. */
  events: EventRecord[];
}

interface LoggedEvent extends EventRecord {
  seq: number;
  /** Veio de outro processo (`addRemoteEvents`): só para o visual/som, systems não leem. */
  remote?: boolean;
  depth: number;
  chain: string[];
}

interface EntityData {
  components: Map<string, { def: ComponentDef<any>; value: any }>;
  hidden: boolean;
  scope: string | undefined;
}

type Command =
  | { kind: 'spawn'; id: EntityId; components: ComponentInit<any>[]; hidden: boolean; scope: string | undefined }
  | { kind: 'enter'; state: StateDef }
  | { kind: 'exit'; state: StateDef }
  | { kind: 'despawn'; id: EntityId }
  | { kind: 'add'; id: EntityId; init: ComponentInit<any> }
  | { kind: 'remove'; id: EntityId; component: string };

const ENTITY_ID = /^\S+$/;

export class World {
  readonly tickRate: number;
  /** Jogador deste processo (ver `SystemContext.localPlayer`). O cliente de rede troca ao entrar. */
  localPlayer: string = LOCAL_PLAYER;
  /**
   * Só visual (não é estado, não entra no hash): deslocamento de desenho por entidade, que o
   * renderer soma à posição. O cliente de rede põe aqui o tamanho de cada correção do servidor
   * e o diminui a cada tick (some em ~0,1 s), para a tela deslizar em vez de pular. Consultas
   * com `by` do jogador local (raycast/overlap) usam a posição da tela: posição + este deslocamento.
   */
  readonly visualOffsets = new Map<EntityId, { x: number; y: number; z: number }>();
  /**
   * Só visual: entidades que o renderer não desenha agora (a simulação continua). O cliente de rede
   * esconde aqui a bala prevista de outro jogador enquanto ela ainda não existe no momento interpolado.
   */
  readonly visualHidden = new Set<EntityId>();
  /** Lag compensation: o cliente/servidor de rede pluga aqui (ver `hits.ts`). Sem rede, null. */
  hitAuthority: HitAuthority | null = null;
  readonly dt: number;
  readonly seed: number;
  private _frame = 0;
  private _paused = false;
  private readonly entities = new Map<EntityId, EntityData>();
  private systems: SystemDef[] = [];
  private schedule = new Map<Stage, SystemDef[]>();
  private readonly lastRun = new Map<string, number>();
  private listeners: ListenerDef[] = [];
  private handlers = new Map<string, Array<{ listener: string; handler: ListenerDef['handlers'][number]['handler'] }>>();
  private readonly eventRetentionTicks: number;
  private readonly eventLog: LoggedEvent[] = [];
  private seq = 0;
  /** Último `seq` já entregue a cada system (cursor de `events.read`). */
  private readonly cursors = new Map<string, number>();
  /** Eventos emitidos no stage em execução: os listeners os tratam no fim do stage. */
  private stageEvents: LoggedEvent[] | null = null;
  private emitter: { by: string; depth: number; chain: string[] } | null = null;
  /** Fila de comandos estruturais enquanto um stage roda; null = fora de stage (aplica na hora). */
  private pending: Command[] | null = null;
  /** Componentes escritos pelo system em execução, para validar depois dele. */
  private written: Array<{ id: EntityId; def: ComponentDef<any> }> | null = null;
  private readonly scenes: Readonly<Record<string, SceneDef>>;
  private current: { id: string; def: SceneDef; params: unknown } | null = null;
  private nextScene: { id: string; params: unknown; atFrame: number } | null = null;
  private loading: Promise<void> | null = null;
  private loadError: Error | null = null;
  private poison: { error: Error; frame: number } | null = null;
  private sceneMusic: string | null | undefined = undefined;
  private uiQueue: UiCommand[] = [];
  private readonly saveStore: SaveStore;
  private readonly resourcesLive = new Map<string, { def: ResourceDef; state: any; handle: any }>();
  private saveWrites = new Map<string, string | null>();
  /** Diagnósticos de fora de um tick (ex.: save corrompido lido no setup): viram evento no começo do próximo tick. */
  private diagnostics: Array<{ save: string; slot: string; problem: string }> = [];
  private readonly uiLog: UiCommand[] = [];
  /** Tick até o qual (exclusive) a simulação fica congelada por hit-stop. */
  private frozenUntil = 0;
  private physics: PhysicsStep | null = null;
  private readonly states = new Map<string, StateDef>();
  private readonly knownStates = new Map<string, StateDef>();
  private readonly injected: Array<{ event: EventDef<any>; payload: unknown }> = [];
  readonly sceneControl: SceneControl;
  private readonly inputBuffer: InputBuffer | null;
  /** Escrita de input por dispositivos, testes e agentes. Amostrado no início de cada tick. */
  readonly input: {
    set(action: string, value: InputValue, player?: string): void;
    press(action: string, player?: string): void;
    schedule(changes: readonly InputChange[]): void;
    /** Mudanças gravadas por tick (sem ações `local`): é o que um replay reproduz. */
    recorded(): InputChange[];
    /** Amostra do último tick de um jogador (o que a rede manda). */
    sampled(player?: string): Record<string, InputValue>;
    /** Input "ao vivo" (teclado/agente, ainda não amostrado) e toques pendentes; `restoreLive` devolve. */
    live(player?: string): { values: Record<string, InputValue>; taps: string[] };
    restoreLive(state: { values: Record<string, InputValue>; taps: string[] }, player?: string): void;
  };
  readonly stateControl: StateControl;
  /**
   * UI por id, como faria um jogador (o overlay do browser chama o mesmo):
   * aplica no começo do próximo tick e grava para replay.
   */
  /** Saves do jogo (os mesmos de `ctx.saves`): síncronos; a gravação no store acontece depois do tick. */
  readonly saves: SavesApi;
  readonly ui: {
    click(id: EntityId): void;
    navigate(dir: UiDirection): void;
    confirm(): void;
    /** Texto de um `UiInput` (o texto inteiro, não um pedaço): limpo, cortado em `maxLength`, vira `ui.changed`. */
    type(id: EntityId, value: string): void;
    /** Enter num `UiInput`: vira `ui.submitted` com o texto atual. */
    submit(id: EntityId): void;
    /** Põe o foco num botão ou campo (clique no campo, no browser). */
    focus(id: EntityId): void;
    /** Botão ou campo com foco agora, ou null. */
    focused(): EntityId | null;
    /** Botões e campos que aceitam foco agora (no painel com foco preso, se houver). */
    buttons(): EntityId[];
    recorded(): UiCommand[];
    schedule(commands: readonly UiCommand[]): void;
  };

  /** Catálogo de assets do projeto (id → tipo). Sem catálogo, referências a asset não são conferidas. */
  private readonly assets: Readonly<Record<string, AssetKind>> | null;

  constructor(opts: { tickRate?: number; seed?: number; eventRetentionTicks?: number; scenes?: Record<string, SceneDef>; input?: InputDef; assets?: Record<string, AssetKind>; saves?: SaveStore } = {}) {
    this.saveStore = opts.saves ?? memorySaveStore();
    this.assets = opts.assets ?? null;
    this.tickRate = opts.tickRate ?? 60;
    if (!Number.isInteger(this.tickRate) || this.tickRate <= 0) throw new RangeError(`tickRate must be a positive integer, got ${this.tickRate}`);
    this.seed = opts.seed ?? 1;
    if (!Number.isInteger(this.seed)) throw new RangeError(`seed must be an integer, got ${this.seed}`);
    this.dt = 1 / this.tickRate;
    this.eventRetentionTicks = opts.eventRetentionTicks ?? 600;
    if (!Number.isInteger(this.eventRetentionTicks) || this.eventRetentionTicks < 1) throw new RangeError(`eventRetentionTicks must be a positive integer, got ${this.eventRetentionTicks}`);
    this.scenes = opts.scenes ?? {};
    this.inputBuffer = opts.input ? new InputBuffer(opts.input) : null;
    const buffer = () => {
      if (!this.inputBuffer) throw new Error('this world has no input map: pass `input: defineInput({...})` to new World');
      return this.inputBuffer;
    };
    this.input = {
      set: (action, value, player = LOCAL_PLAYER) => buffer().set(player, action, value),
      press: (action, player = LOCAL_PLAYER) => buffer().press(player, action),
      schedule: (changes) => buffer().schedule(changes),
      recorded: () => buffer().recorded(),
      sampled: (player = LOCAL_PLAYER) => buffer().samples().current[player] ?? {},
      live: (player = LOCAL_PLAYER) => buffer().liveOf(player),
      restoreLive: (state, player = LOCAL_PLAYER) => buffer().setLive(player, state),
    };
    const onSaveProblem = (save: string, slot: string, problem: string) => {
      if (this.emitter && this.stageEvents) this.emit(SaveCorrupted, { save, slot, problem });
      else this.diagnostics.push({ save, slot, problem });
    };
    const write = (save: { id: string }, slot: string, json: string | null) => {
      this.saveWrites.set(saveKey(save as never, slot), json);
      if (this.emitter && this.stageEvents) this.emit(SaveWritten, { save: save.id, slot });
      if (!this.inTick) this.flushSaves();
    };
    this.saves = {
      load: (save, slot = 'default') => {
        const pending = this.saveWrites.get(saveKey(save, slot));
        if (pending !== undefined && pending !== null) return structuredClone(JSON.parse(pending).data);
        const { value, problem } = readSave(this.saveStore, save, slot);
        if (problem) onSaveProblem(save.id, slot, problem);
        return value;
      },
      save: (save, slot, value) => write(save, slot, encodeSave(save, value)),
      update: (save, slot, fn) => {
        const value = this.saves.load(save, slot);
        fn(value);
        write(save, slot, encodeSave(save, value));
      },
      exists: (save, slot = 'default') => {
        const pending = this.saveWrites.get(saveKey(save, slot));
        return pending !== undefined ? pending !== null : this.saveStore.read(saveKey(save, slot)) !== undefined;
      },
      reset: (save, slot = 'default') => write(save, slot, null),
      list: (save) => {
        const slots = new Set(this.saveStore.keys().filter((k) => k.startsWith(`${save.id}/`)).map((k) => k.slice(save.id.length + 1)));
        for (const [k, v] of this.saveWrites) if (k.startsWith(`${save.id}/`)) { if (v === null) slots.delete(k.slice(save.id.length + 1)); else slots.add(k.slice(save.id.length + 1)); }
        return [...slots].sort();
      },
    };
    this.ui = {
      click: (id) => {
        if (!this.entities.has(id) || !this.entities.get(id)!.components.has(UiButton.id)) throw new Error(`ui.click('${id}'): not a button (buttons now: ${uiScope(this).buttons.join(', ') || 'none'})`);
        this.uiQueue.push({ frame: this._frame, kind: 'click', entity: id });
      },
      navigate: (dir) => { this.uiQueue.push({ frame: this._frame, kind: 'navigate', dir }); },
      type: (id, value) => { this.uiQueue.push({ frame: this._frame, kind: 'type', entity: this.uiInput(id, 'type'), value: String(value) }); },
      submit: (id) => { this.uiQueue.push({ frame: this._frame, kind: 'submit', entity: this.uiInput(id, 'submit') }); },
      focus: (id) => {
        if (!this.entities.has(id) || ![UiButton.id, UiInput.id].some((c) => this.entities.get(id)!.components.has(c))) throw new Error(`ui.focus('${id}'): not a button or input (now: ${uiScope(this).buttons.join(', ') || 'none'})`);
        this.uiQueue.push({ frame: this._frame, kind: 'focus', entity: id });
      },
      confirm: () => { this.uiQueue.push({ frame: this._frame, kind: 'confirm' }); },
      focused: () => this.query(UiFocused)[0]?.id ?? null,
      buttons: () => uiScope(this).buttons,
      recorded: () => this.uiLog.map((c) => ({ ...c })),
      schedule: (commands) => { this.uiQueue.push(...commands.map((c) => ({ ...c }))); this.uiQueue.sort((a, b) => a.frame - b.frame); },
    };
    for (const id of Object.keys(this.scenes)) if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) throw new Error(`scene id '${id}' must be kebab-case (the file name without .scene.ts)`);
    const world = this;
    this.sceneControl = {
      get id() { return world.current?.id ?? null; },
      get next() { return world.current?.def.next ?? null; },
      get params() { return world.current?.params; },
      go: (id, o = {}) => world.requestScene(id, o.params, o.delay),
      restart: (o = {}) => {
        if (!world.current) throw new Error('scene.restart(): no scene is running');
        world.requestScene(world.current.id, world.current.params, o.delay);
      },
    };
    this.stateControl = {
      enter: (state) => { if (!world.states.has(state.id)) world.command({ kind: 'enter', state }); },
      exit: (state) => { if (world.states.has(state.id)) world.command({ kind: 'exit', state }); },
      active: (state) => world.states.has(state.id),
    };
  }

  // ---------- cenas ----------

  /** Carrega a cena e roda o `setup` (que pode ser async) antes do primeiro tick dela. */
  async start(sceneId: string, params?: unknown): Promise<void> {
    if (this.loading) throw new Error(`start('${sceneId}'): another scene is still loading; await world.ready() first`);
    this.load(sceneId, params);
    await this.ready();
  }

  /** Resolve quando nenhuma cena estiver carregando. */
  async ready(): Promise<void> {
    while (this.loading) await this.loading;
    if (this.loadError) throw this.loadError;
  }

  private requestScene(id: string, params: unknown, delay: Delay | undefined): void {
    if (!(id in this.scenes)) throw new Error(`scene '${id}' does not exist (known: ${Object.keys(this.scenes).join(', ') || 'none'})`);
    if (this.nextScene) throw new Error(`scene change to '${id}' requested, but a change to '${this.nextScene.id}' is already pending`);
    const ticks = !delay ? 0 : 'ticks' in delay ? delay.ticks : Math.round(delay.seconds * this.tickRate);
    if (!Number.isInteger(ticks) || ticks < 0) throw new Error(`scene delay must be a non-negative number of ticks, got ${ticks}`);
    this.nextScene = { id, params: structuredClone(params), atFrame: this._frame + ticks };
  }

  private load(id: string, params: unknown): void {
    const def = this.scenes[id];
    if (!def) throw new Error(`scene '${id}' does not exist (known: ${Object.keys(this.scenes).join(', ') || 'none'})`);
    // Trocar de cena destrói entidades, estados, systems e listeners da cena anterior.
    this.entities.clear();
    this.states.clear();
    this.systems = [];
    this.listeners = [];
    this.handlers = new Map();
    this.schedule = new Map();
    this.lastRun.clear();
    this.cursors.clear();
    this._paused = false;
    this.nextScene = null;
    this.loadError = null;
    this.poison = null; // recomeçar a cena limpa o estado envenenado
    this.frozenUntil = 0;
    this.resourcesLive.clear(); // resources são da cena
    this.current = { id, def, params };
    if (def.music) this.checkAudio(def.music, `scene '${id}' music`);
    this.sceneMusic = def.music;
    const where = `scene '${id}'${def.source ? ` (${def.source})` : ''}`;
    try {
      this.addSystems([...def.systems]);
      this.addListeners([...def.listeners]);
    } catch (err) {
      throw new Error(`${where}: ${(err as Error).message}`, { cause: err });
    }
    const result = def.setup?.({
      world: this,
      spawn: (eid, comps, o) => this.spawn(eid, comps, o),
      resource: (def, p) => this.resource(def, p),
      saves: this.saves,
      params,
      random: systemRandom(this.seed, `scene:${id}`, this._frame),
    });
    if (result instanceof Promise) {
      // Falha fica guardada: ready() e o próximo step() a relançam, em vez de seguir com a cena pela metade.
      this.loading = result.then(
        () => { this.loading = null; },
        (err: Error) => { this.loading = null; this.loadError = new Error(`${where}: setup failed: ${err.message}`, { cause: err }); },
      );
    }
  }

  get frame(): number {
    return this._frame;
  }

  /** Ids das cenas registradas (para CLI e ferramentas). */
  get sceneIds(): string[] {
    return Object.keys(this.scenes);
  }

  /** Mapa de ações (para dispositivos ligarem teclas/botões às ações). */
  get inputMap(): InputDef | null {
    return this.inputBuffer?.def ?? null;
  }

  /** Erro que travou o world (exceção em system/listener/cena). `observe` continua funcionando para diagnóstico. */
  get poisoned(): Error | null {
    return this.poison?.error ?? null;
  }

  get paused(): boolean {
    return this._paused;
  }

  /** Congela fixedUpdate e postPhysics (e a física, quando existir). `update` continua. */
  pause(): void {
    this._paused = true;
  }

  resume(): void {
    this._paused = false;
  }

  /** Liga o adapter de física. Um por world. */
  setPhysics(physics: PhysicsStep): void {
    if (this.physics) throw new Error(`physics already set ('${this.physics.id}')`);
    this.physics = physics;
  }

  addSystems(systems: SystemDef[]): void {
    const next = [...this.systems, ...systems];
    this.schedule = orderSystems(next); // valida tudo antes de aceitar
    this.systems = next;
    // System novo não lê eventos anteriores à sua chegada.
    for (const s of systems) this.cursors.set(s.id, this.seq);
  }

  /** Listeners rodam no fim do stage, nesta ordem (lista), e na ordem dos `on(...)` de cada um. */
  addListeners(listeners: ListenerDef[]): void {
    const ids = new Set(this.listeners.map((l) => l.id));
    for (const l of listeners) {
      if (ids.has(l.id)) throw new Error(`listener '${l.id}' registered twice`);
      ids.add(l.id);
    }
    this.listeners = [...this.listeners, ...listeners];
    this.handlers = new Map();
    for (const l of this.listeners) {
      for (const { event, handler } of l.handlers) {
        const list = this.handlers.get(event.id) ?? [];
        list.push({ listener: l.id, handler });
        this.handlers.set(event.id, list);
      }
    }
  }

  /** Ordem efetiva por stage (para inspeção e MCP/CLI). */
  getSchedule(): Record<Stage, string[]> {
    return Object.fromEntries([...this.schedule].map(([stage, list]) => [stage, list.map((s) => s.id)])) as Record<Stage, string[]>;
  }

  // ---------- entidades ----------

  /** `components` pode ser a saída de um prefab: os filhos dele viram `id/nome`. */
  spawn(id: EntityId, components: ComponentInit<any>[] | PrefabOutput, opts: { hidden?: boolean; scope?: StateDef } = {}): void {
    const fail = (msg: string) => { const at = callSite(); throw new Error(`${msg}${at ? ` (at ${at})` : ''}`); };
    if (!ENTITY_ID.test(id)) fail(`entity id must be a non-empty string without spaces, got '${id}'`);
    if (this.entities.has(id) || this.pending?.some((c) => c.kind === 'spawn' && c.id === id)) fail(`entity '${id}' already exists`);
    const slash = id.lastIndexOf('/');
    const parent = id.slice(0, slash);
    if (slash > 0 && !this.entities.has(parent) && !this.pending?.some((c) => c.kind === 'spawn' && c.id === parent)) fail(`entity '${id}': parent '${parent}' does not exist`);
    const seen = new Set<string>();
    for (const init of components) {
      if (seen.has(init.component.id)) fail(`entity '${id}': component ${init.component.id} given twice`);
      seen.add(init.component.id);
      const missing = this.missingAsset(init.component, init.value);
      if (missing) fail(`entity '${id}': ${missing}`);
    }
    this.command({ kind: 'spawn', id, components: [...components], hidden: opts.hidden ?? false, scope: opts.scope?.id });
    const children = (components as PrefabOutput).children;
    for (const [name, comps] of Object.entries(children ?? {})) this.spawn(`${id}/${name}`, comps, opts.scope ? { scope: opts.scope } : {});
  }

  despawn(id: EntityId): void {
    this.require(id);
    this.command({ kind: 'despawn', id });
  }

  exists(id: EntityId): boolean {
    return this.entities.has(id);
  }

  entity(id: EntityId): EntityRef {
    this.require(id);
    return this.ref(id);
  }

  /** Entidades com todos os componentes dados, em ordem de spawn. */
  query(...components: ComponentDef<any>[]): EntityRef[] {
    const out: EntityRef[] = [];
    for (const [id, e] of this.entities) {
      if (components.every((c) => e.components.has(c.id))) out.push(this.ref(id));
    }
    return out;
  }

  // ---------- simulação ----------

  /** Avança exatamente `frames` ticks. Devolve o tick atual. */
  step(frames = 1): number {
    if (!Number.isInteger(frames) || frames < 0) throw new RangeError(`frames must be a non-negative integer, got ${frames}`);
    for (let i = 0; i < frames; i++) {
      if (this.poison) throw new Error(`world-poisoned: an error at tick ${this.poison.frame} left the state inconsistent; start the scene again. Cause: ${this.poison.error.message}`, { cause: this.poison.error });
      if (this.loadError) throw this.loadError;
      if (this.loading) throw new Error(`scene '${this.current?.id}' is still loading; await world.ready() before stepping`);
      try {
        this.tick();
      } catch (err) {
        // Estado pode ter ficado pela metade (systems anteriores já escreveram): não deixar seguir.
        this.poison = { error: err as Error, frame: this._frame };
        throw err;
      }
    }
    return this._frame;
  }

  private inTick = false;
  private _externalWrites = 0;

  /**
   * Quantas vezes o estado foi mudado fora de um tick (spawn, despawn, write, add, remove, show, hide
   * chamados por testes, ferramentas ou código fora dos systems). O cliente de rede usa para saber
   * que a previsão pode não valer mais e reconciliar mesmo quando o snapshot bate com o previsto.
   */
  get externalWrites(): number {
    return this._externalWrites;
  }

  private tick(): void {
    this.inTick = true;
    try {
      this.tickInner();
    } finally {
      this.inTick = false;
    }
    this.flushSaves(); // I/O fora do tick
  }

  private flushSaves(): void {
    for (const [k, v] of this.saveWrites) { if (v === null) this.saveStore.remove(k); else this.saveStore.write(k, v); }
    this.saveWrites.clear();
  }

  private tickInner(): void {
    this.inputBuffer?.sample(this._frame); // uma amostra por tick, antes de qualquer stage (inclusive pausado)
    this.runUi(); // cliques e navegação de UI, também com o jogo pausado (menus)
    if (this.injected.length) {
      const due = this.injected.splice(0);
      this.external('net', () => { for (const d of due) this.emit(d.event, d.payload); });
    }
    const frozen = this._paused || this._frame < this.frozenUntil;
    for (const stage of TICK_STAGES) {
      if (frozen && stage !== 'update') continue;
      this.runStage(stage);
      if (stage === 'fixedUpdate' && this.physics) this.runPhysics(this.physics);
    }
    this._frame++;
    // Troca de cena: fim do tick, nunca no meio de um stage.
    if (this.nextScene && this.nextScene.atFrame < this._frame) this.load(this.nextScene.id, this.nextScene.params);
  }

  private runStage(stage: Stage): void {
    this.pending = [];
    this.stageEvents = [];
    if (stage === TICK_STAGES[0] && this.sceneMusic !== undefined) {
      this.emitter = { by: `scene:${this.current?.id}`, depth: 0, chain: [] };
      this.audioControl.music(this.sceneMusic, { fade: 1 });
      this.emitter = null;
      this.sceneMusic = undefined;
    }
    try {
      for (const system of this.schedule.get(stage) ?? []) {
        if (!this.due(system)) continue;
        if (system.when.some((s) => !this.states.has(s.id))) continue;
        const last = this.lastRun.get(system.id) ?? -1;
        // events.read entrega o que foi emitido entre a execução anterior e o início desta.
        const from = this.cursors.get(system.id) ?? 0;
        const until = this.seq;
        const reads = new Set(system.reads.map((e) => e.id));
        const world = this;
        const ctx: SystemContext = {
          world: this,
          entities: this.query(...system.query),
          events: {
            read: <P>(event: EventDef<P>) => {
              if (!reads.has(event.id)) throw new Error(`reads '${event.id}' without declaring it in reads: [...]`);
              return this.eventLog.filter((e) => e.name === event.id && e.seq > from && e.seq <= until && !e.remote).map((e) => e.payload as P);
            },
          },
          emit: (event, payload) => this.emit(event, payload),
          audio: this.audioControl,
          hitStop: (n) => this.requestHitStop(n),
          resource: (def) => this.resource(def),
          saves: this.saves,
          scene: this.sceneControl,
          state: this.stateControl,
          get input() { return world.inputState(world.localPlayer); },
          get localPlayer() { return world.localPlayer; },
          inputOf: (playerId) => this.inputState(playerId),
          time: { tick: this._frame, dt: this.dt, elapsed: this._frame * this.dt, sinceLastRun: (this._frame - last) * this.dt },
          random: systemRandom(this.seed, system.id, this._frame),
        };
        this.written = [];
        this.emitter = { by: system.id, depth: 0, chain: [] };
        try {
          system.update(ctx);
        } catch (err) {
          throw new Error(`system '${system.id}' (${stage}, tick ${this._frame}) failed: ${(err as Error).message}`, { cause: err });
        } finally {
          this.emitter = null;
        }
        if (system.reads.length > 0) this.cursors.set(system.id, until);
        for (const w of this.written) {
          const value = this.entities.get(w.id)?.components.get(w.def.id)?.value;
          const problem = w.def.check(value) ?? this.missingAsset(w.def, value);
          if (problem) throw new Error(`system '${system.id}' wrote invalid ${w.def.id} on '${w.id}': ${problem}`);
        }
        this.written = null;
        this.lastRun.set(system.id, this._frame);
      }
      this.runListeners(stage);
      const commands = this.pending;
      this.pending = null;
      for (const c of commands) this.apply(c);
    } finally {
      this.pending = null;
      this.written = null;
      this.stageEvents = null;
      this.emitter = null;
    }
    this.pruneEvents();
  }

  private emit<P>(event: EventDef<P>, payload: P): void {
    const from = this.emitter;
    if (!from || !this.stageEvents) throw new Error(`emit('${event.id}') outside a system or listener`);
    const problem = jsonProblem(payload, `${event.id} payload`);
    if (problem) throw new Error(problem);
    if (from.depth >= MAX_EVENT_DEPTH) throw new Error(`event chain deeper than ${MAX_EVENT_DEPTH} (loop?): ${[...from.chain, event.id].join(' → ')}`);
    const record: LoggedEvent = {
      seq: ++this.seq, frame: this._frame, name: event.id, payload: structuredClone(payload),
      by: from.by, heardBy: [], depth: from.depth, chain: [...from.chain, event.id],
    };
    this.eventLog.push(record);
    this.stageEvents.push(record);
  }

  private runListeners(stage: Stage | 'physics' | 'ui' | 'net'): void {
    const queue = this.stageEvents!;
    const randoms = new Map<string, SeededRandom>();
    // A fila cresce se listeners emitirem: eles são tratados na mesma passada.
    for (let i = 0; i < queue.length; i++) {
      const ev = queue[i]!;
      for (const { listener, handler } of this.handlers.get(ev.name) ?? []) {
        let random = randoms.get(listener);
        if (!random) randoms.set(listener, (random = systemRandom(this.seed, listener, this._frame)));
        this.emitter = { by: listener, depth: ev.depth + 1, chain: ev.chain };
        try {
          handler(structuredClone(ev.payload), this.listenerContext(random));
        } catch (err) {
          throw new Error(`listener '${listener}' on '${ev.name}' (${stage}, tick ${this._frame}) failed: ${(err as Error).message}`, { cause: err });
        } finally {
          this.emitter = null;
        }
        ev.heardBy.push(listener);
      }
    }
  }

  private inputState(player: string): InputState {
    if (!this.inputBuffer) throw new Error('this world has no input map: pass `input: defineInput({...})` to new World');
    return this.inputBuffer.state(player);
  }

  private listenerContext(random: SeededRandom): ListenerContext {
    return {
      world: this,
      scene: this.sceneControl,
      state: this.stateControl,
      emit: (event, payload) => this.emit(event, payload),
      audio: this.audioControl,
      hitStop: (n) => this.requestHitStop(n),
      resource: (def) => this.resource(def),
      saves: this.saves,
      time: { tick: this._frame, dt: this.dt, elapsed: this._frame * this.dt },
      random,
    };
  }

  /** Descarta eventos fora da janela, mas nunca um que algum system ainda não leu. */
  private pruneEvents(): void {
    const oldestFrame = this._frame - this.eventRetentionTicks + 1; // guarda os últimos N ticks, contando o atual
    let unread = Infinity;
    for (const s of this.systems) if (s.reads.length > 0) unread = Math.min(unread, this.cursors.get(s.id) ?? 0);
    let drop = 0;
    while (drop < this.eventLog.length && this.eventLog[drop]!.frame < oldestFrame && this.eventLog[drop]!.seq <= unread) drop++;
    if (drop > 0) this.eventLog.splice(0, drop);
  }

  /** Física como um "stage" próprio: eventos de contato passam pelos listeners e comandos são aplicados no fim. */
  private runUi(): void {
    const due: UiCommand[] = [];
    while (this.uiQueue.length > 0 && this.uiQueue[0]!.frame <= this._frame) due.push({ ...this.uiQueue.shift()!, frame: this._frame });
    this.uiLog.push(...due);
    this.external('ui', () => {
      for (const d of this.diagnostics.splice(0)) this.emit(SaveCorrupted, d);
      uiStep(this, due, (event, payload) => this.emit(event, payload));
    });
  }

  private uiInput(id: EntityId, verb: string): EntityId {
    if (!this.entities.has(id) || !this.entities.get(id)!.components.has(UiInput.id)) throw new Error(`ui.${verb}('${id}'): not an input (inputs now: ${this.query(UiInput).map((e) => e.id).join(', ') || 'none'})`);
    return id;
  }

  /** Passo fora dos stages (física, UI): pode emitir e fazer comandos; listeners rodam no fim. */
  private external(id: 'ui' | 'net' | string, run: () => void): void {
    this.pending = [];
    this.stageEvents = [];
    try {
      this.emitter = { by: id, depth: 0, chain: [] };
      try {
        run();
      } catch (err) {
        throw new Error(`${id} (tick ${this._frame}) failed: ${(err as Error).message}`, { cause: err });
      } finally {
        this.emitter = null;
      }
      this.runListeners(id === 'ui' || id === 'net' ? id : 'physics');
      const commands = this.pending;
      this.pending = null;
      for (const c of commands) this.apply(c);
    } finally {
      this.pending = null;
      this.stageEvents = null;
      this.emitter = null;
    }
  }

  private runPhysics(physics: PhysicsStep): void {
    this.pending = [];
    this.stageEvents = [];
    try {
      this.emitter = { by: physics.id, depth: 0, chain: [] };
      try {
        physics.step({ world: this, dt: this.dt, emit: (event, payload) => this.emit(event, payload) });
      } catch (err) {
        throw new Error(`physics '${physics.id}' (tick ${this._frame}) failed: ${(err as Error).message}`, { cause: err });
      } finally {
        this.emitter = null;
      }
      this.runListeners('physics');
      const commands = this.pending;
      this.pending = null;
      for (const c of commands) this.apply(c);
    } finally {
      this.pending = null;
      this.stageEvents = null;
      this.emitter = null;
    }
  }

  private due(system: SystemDef): boolean {
    if (!system.every) return true;
    const ticks = 'ticks' in system.every ? system.every.ticks : Math.round(system.every.seconds * this.tickRate);
    if (!Number.isInteger(ticks) || ticks < 1) throw new Error(`system '${system.id}': every must be at least 1 tick`);
    return (this._frame + 1) % ticks === 0;
  }

  // ---------- observação ----------

  /** Cópia desligada do estado: mexer no resultado nunca altera o world. */
  observe(opts: { entityIds?: EntityId[]; components?: ComponentDef<any>[]; sinceFrame?: number } = {}): Observation {
    const only = opts.components && new Set(opts.components.map((c) => c.id));
    const entities: Observation['entities'] = {};
    const hidden: EntityId[] = [];
    for (const [id, e] of this.entities) {
      if (opts.entityIds && !opts.entityIds.includes(id)) continue;
      const comps: Record<string, unknown> = {};
      for (const [name, { value }] of e.components) if (!only || only.has(name)) comps[name] = value;
      entities[id] = comps;
      if (e.hidden) hidden.push(id);
    }
    const since = opts.sinceFrame ?? 0;
    const events = this.eventLog.filter((e) => e.frame >= since).map(({ frame, name, payload, by, heardBy }) => ({ frame, name, payload, by, heardBy }));
    const resources = Object.fromEntries([...this.resourcesLive].map(([id, r]) => [id, r.def.inspect(r.state)]));
    return structuredClone({ frame: this._frame, simTimeMs: (this._frame * 1000) / this.tickRate, scene: this.current?.id ?? null, states: [...this.states.keys()], entities, hidden, resources, events });
  }

  /**
   * Hash FNV-1a de um JSON canônico do estado (RFC-001 §14): entidades em ordem
   * de spawn, componentes em ordem de inclusão, campos na ordem do schema.
   */
  hash(): string {
    const { frame, scene, states, entities, hidden } = this.observe(); // eventos ficam fora: o hash é de estado
    const resources = Object.fromEntries([...this.resourcesLive].map(([id, r]) => [id, (r.def.serialize ?? r.def.inspect)(r.state)]));
    return fnv1a(JSON.stringify({ frame, scene, states, entities, hidden, resources })).toString(16).padStart(8, '0');
  }

  /**
   * Evento vindo de fora da simulação (rede: jogador entrou/saiu). Emitido no
   * começo do próximo tick, antes dos stages, como os cliques de UI.
   */
  inject<P>(event: EventDef<P>, payload: P): void {
    const problem = jsonProblem(payload, 'payload');
    if (problem) throw new Error(`world.inject('${event.id}'): ${problem}`);
    this.injected.push({ event, payload: structuredClone(payload) });
  }

  /** Estado para rede (ver `NetState`). Fora de um tick. */
  netState(): NetState {
    if (this.inTick) throw new Error('world.netState() cannot run inside a tick');
    const entities: NetState['entities'] = [...this.entities].filter(([, e]) => !isLocal(e)).map(([id, e]) => [id, { hidden: e.hidden, scope: e.scope ?? null, components: Object.fromEntries([...e.components].map(([name, { value }]) => [name, value])) }]);
    return structuredClone({ frame: this._frame, scene: this.current?.id ?? null, states: [...this.states.keys()], entities, inputs: this.inputBuffer?.samples() ?? { current: {}, previous: {} }, frozenUntil: this.frozenUntil, paused: this._paused });
  }

  /**
   * Volta o world para um `NetState` (reconciliação no cliente). Não roda
   * hooks de estado nem setup: é cópia de estado. Eventos do tick restaurado em
   * diante são descartados (a re-simulação emite de novo). `keepLiveInput`:
   * jogadores cujo input "ao vivo" é deste processo (o local), não da amostra.
   */
  restoreNetState(s: NetState, opts: { keepLiveInput?: readonly string[] } = {}): void {
    if (this.inTick) throw new Error('world.restoreNetState() cannot run inside a tick');
    if (s.scene !== (this.current?.id ?? null)) throw new Error(`net: snapshot is for scene '${s.scene}', this world is in '${this.current?.id ?? null}'`);
    const known = new Map<string, ComponentDef<any>>();
    for (const e of this.entities.values()) for (const [name, { def }] of e.components) known.set(name, def);
    const keep = [...this.entities].filter(([, e]) => isLocal(e)); // câmera, UI: deste cliente, não do servidor
    this.entities.clear();
    for (const [id, e] of keep) this.entities.set(id, e);
    for (const [id, e] of s.entities) {
      const components = new Map<string, { def: ComponentDef<any>; value: any }>();
      for (const [name, value] of Object.entries(e.components)) {
        const def = known.get(name) ?? componentById(name);
        if (!def) throw new Error(`net: snapshot has component '${name}' on '${id}', which this build does not define (client and server on different versions?)`);
        components.set(name, { def, value: structuredClone(value) });
      }
      this.entities.set(id, { components, hidden: e.hidden, scope: e.scope ?? undefined });
    }
    this.states.clear();
    for (const id of s.states) this.states.set(id, this.knownStates.get(id) ?? defineState(id));
    this.inputBuffer?.restoreSamples(s.inputs, opts.keepLiveInput ?? []);
    this.frozenUntil = s.frozenUntil;
    this._paused = s.paused;
    this._frame = s.frame;
    for (let i = this.eventLog.length - 1; i >= 0; i--) if (this.eventLog[i]!.frame >= s.frame) this.eventLog.splice(i, 1);
    this.poison = null;
  }

  /**
   * Eventos que outro processo simulou (rede: o servidor manda os do intervalo entre snapshots).
   * Entram no log para quem só reage no visual/som (`createEventFeed`); a simulação não os relê.
   */
  addRemoteEvents(events: ReadonlyArray<{ frame: number; name: string; payload: unknown }>): void {
    for (const e of events) this.eventLog.push({ frame: e.frame, name: e.name, payload: structuredClone(e.payload), by: 'net', heardBy: [], seq: this.seq++, depth: 0, chain: [], remote: true });
  }

  /** Resource da cena: cria no primeiro acesso (com `params`, se vier do setup). */
  resource<R extends ResourceDef<any, any, any>>(def: R, params?: unknown): R['Handle'] {
    let live = this.resourcesLive.get(def.id);
    if (live && live.def !== def) throw new Error(`resource id '${def.id}' is defined twice`);
    if (!live) {
      const state = def.create(params);
      if (!state || typeof state !== 'object') throw new Error(`resource '${def.id}': create() must return an object`);
      live = { def, state, handle: resourceHandle(def, state, (op, args) => { if (this.emitter && this.stageEvents) this.emit(ResourceOp, { resource: def.id, op, args }); }) };
      this.resourcesLive.set(def.id, live);
    }
    return live.handle;
  }

  // ---------- interno ----------

  private readonly audioControl: AudioControl = {
    play: (sound, o = {}) => {
      this.checkAudio(sound, 'audio.play');
      const volume = o.volume ?? 1;
      const pitch = o.pitch ?? 1;
      if (!(volume >= 0 && volume <= 1)) throw new Error(`audio.play('${sound}'): volume must be in [0, 1], got ${volume}`);
      if (!(pitch > 0)) throw new Error(`audio.play('${sound}'): pitch must be > 0, got ${pitch}`);
      let at: AudioPoint | null = null;
      if (typeof o.at === 'string') {
        at = entityPosition(this, o.at);
        if (!at && this.exists(o.at)) throw new Error(`audio.play('${sound}'): entity '${o.at}' has no Transform2D or Transform3D to play at`);
      } else if (o.at !== undefined) {
        const { x, y, z } = o.at;
        if (![x, y, ...(z === undefined ? [] : [z])].every(Number.isFinite)) throw new Error(`audio.play('${sound}'): at must be an entity id or { x, y, z? } with finite numbers, got ${JSON.stringify(o.at)}`);
        at = z === undefined ? { x, y } : { x, y, z };
      }
      this.emit(AudioPlayed, { sound, volume, pitch, bus: o.bus ?? 'sfx', ...(at ? { at } : {}) });
    },
    music: (track, o = {}) => {
      if (track !== null) this.checkAudio(track, 'audio.music');
      this.emit(MusicChanged, { track, volume: o.volume ?? 1, fade: o.fade ?? 1 });
    },
  };

  private requestHitStop(ticks: number): void {
    if (!Number.isInteger(ticks) || ticks < 0 || ticks > 60) throw new Error(`hitStop(${ticks}): expected an integer tick count in [0, 60]`);
    // Começa no próximo tick; pedidos no mesmo período não somam, vale o mais longo.
    this.frozenUntil = Math.max(this.frozenUntil, this._frame + 1 + ticks);
  }

  /** Ticks de hit-stop que ainda faltam (para HUD, testes e ferramentas). */
  get hitStopLeft(): number {
    return Math.max(0, this.frozenUntil - this._frame);
  }

  private checkAudio(id: string, what: string): void {
    if (!this.assets) return;
    const kind = this.assets[id];
    if (kind === 'audio') return;
    const near = suggest(id, Object.keys(this.assets).filter((a) => this.assets![a] === 'audio'));
    throw new Error(`${what}('${id}'): ${kind ? `'${id}' is a ${kind}, not audio` : `unknown audio asset${near.length ? ` (did you mean ${near.map((n) => `'${n}'`).join(', ')}?)` : ''}; put the file under assets/ (ogg, mp3 or wav)`}`);
  }

  /** Mensagem se o valor referencia um asset que não está no catálogo (ou de outro tipo). */
  private missingAsset(def: ComponentDef<any>, value: unknown): string | null {
    if (!this.assets) return null;
    for (const ref of assetRefs(def.fields, value, def.id)) {
      const kind = this.assets[ref.id];
      if (kind === ref.kind) continue;
      if (kind) return `${ref.path}: asset '${ref.id}' is a ${kind}, expected ${ref.kind}`;
      const near = suggest(ref.id, Object.keys(this.assets).filter((id) => this.assets![id] === ref.kind));
      return `${ref.path}: unknown asset '${ref.id}'${near.length ? ` (did you mean ${near.map((n) => `'${n}'`).join(', ')}?)` : ''}; assets are files under assets/, id = path without extension`;
    }
    return null;
  }

  private command(c: Command): void {
    if (!this.inTick) this._externalWrites++;
    if (this.pending) this.pending.push(c);
    else this.apply(c);
  }

  private apply(c: Command): void {
    switch (c.kind) {
      case 'spawn': {
        const components = new Map(c.components.map((init) => [init.component.id, { def: init.component, value: structuredClone(init.value) }]));
        this.entities.set(c.id, { components, hidden: c.hidden, scope: c.scope });
        return;
      }
      case 'enter': {
        this.states.set(c.state.id, c.state);
        this.knownStates.set(c.state.id, c.state);
        c.state.onEnter?.(this.listenerContext(systemRandom(this.seed, `state:${c.state.id}`, this._frame)));
        return;
      }
      case 'exit': {
        this.states.delete(c.state.id);
        for (const [id, e] of [...this.entities]) if (e.scope === c.state.id && this.entities.has(id)) this.apply({ kind: 'despawn', id });
        c.state.onExit?.(this.listenerContext(systemRandom(this.seed, `state:${c.state.id}`, this._frame)));
        return;
      }
      case 'despawn': {
        // Filhos (`pai/nome`) saem junto. Despawn repetido no mesmo stage é ignorado.
        for (const id of [...this.entities.keys()]) if (id === c.id || id.startsWith(`${c.id}/`)) this.entities.delete(id);
        return;
      }
      case 'add': {
        const e = this.entities.get(c.id);
        if (!e) return; // despawnado antes no mesmo stage
        if (e.components.has(c.init.component.id)) throw new Error(`entity '${c.id}' already has ${c.init.component.id}`);
        e.components.set(c.init.component.id, { def: c.init.component, value: structuredClone(c.init.value) });
        return;
      }
      case 'remove':
        this.entities.get(c.id)?.components.delete(c.component);
        return;
    }
  }

  private require(id: EntityId): EntityData {
    const e = this.entities.get(id);
    if (!e) throw new Error(`entity '${id}' does not exist`);
    return e;
  }

  private ref(id: EntityId): EntityRef {
    const world = this;
    const data = () => world.require(id);
    const get = (c: ComponentDef<any>) => {
      const slot = data().components.get(c.id);
      if (!slot) throw new Error(`entity '${id}' has no ${c.id}`);
      return slot.value;
    };
    return {
      id,
      get visible() { return !data().hidden; },
      has: (c) => data().components.has(c.id),
      read: (c) => get(c),
      write: (c) => {
        const value = get(c);
        if (!world.inTick) world._externalWrites++;
        world.written?.push({ id, def: c });
        return value;
      },
      add: (init) => {
        data();
        const missing = world.missingAsset(init.component, init.value);
        if (missing) throw new Error(`entity '${id}': ${missing}`);
        world.command({ kind: 'add', id, init });
      },
      remove: (c) => { data(); world.command({ kind: 'remove', id, component: c.id }); },
      child: (name) => world.entity(`${id}/${name}`),
      spawnChild: (name, components) => world.spawn(`${id}/${name}`, components),
      show: () => { data().hidden = false; if (!world.inTick) world._externalWrites++; },
      hide: () => { data().hidden = true; if (!world.inTick) world._externalWrites++; },
    };
  }
}

/** Até 3 ids parecidos (distância de edição ≤ 3, ou mesmo nome de arquivo), do mais parecido ao menos. */
function suggest(id: string, candidates: string[]): string[] {
  const dist = (a: string, b: string) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0]![j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length]![b.length]!;
  };
  const name = id.split('/').pop();
  return candidates.map((c) => ({ c, d: c.split('/').pop() === name ? 0 : dist(id, c) })).filter((x) => x.d <= 3).sort((x, y) => x.d - y.d).slice(0, 3).map((x) => x.c);
}
