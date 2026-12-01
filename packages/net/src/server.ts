/**
 * Servidor autoritativo (RFC-004): um World headless roda a cena; cada jogador
 * só manda input. Input chega marcado com o tick do cliente e é aplicado quando
 * o servidor chega nesse tick. A cada `snapshotEvery` ticks, todos recebem o
 * estado oficial. Não importa transporte: recebe `Link`s.
 */
import { NET_DEFAULTS, componentById, type HitClaim, type InputValue, type NetState, type Vec3, type World } from '@vibe-engine/core';
import { diffState, type NetDelta } from './delta.ts';
import { positions, type Position } from './positions.ts';

/** Quantos ticks de snapshots o servidor guarda como base de diferença (~2 s a 60 Hz). */
const HISTORY_TICKS = 120;
import { PROTOCOL, prefixed, type ClientMessage, type Link, type RemoteEvent, type ServerMessage } from './protocol.ts';
import { NetPlayerAway, NetPlayerBack, NetPlayerJoined, NetPlayerLeft } from './events.ts';

export interface NetServerOptions {
  /** Ticks entre snapshots. Padrão 3 (20/s a 60 Hz). */
  snapshotEvery?: number;
  maxPlayers?: number;
  /** Versão do jogo: cliente diferente é recusado com erro claro. */
  version?: string;
  /** Ticks que um jogador que caiu continua na sala esperando voltar com o token. Padrão 600 (10 s a 60 Hz). */
  reconnectGraceTicks?: number;
  /** O cliente pediu para sair da sala: a conexão volta para quem a deu (o lobby). */
  onRelease?: (link: Link) => void;
  /**
   * Lag compensation das consultas com `by` (`raycast`/`overlap` do 2d/3d). `false` desliga.
   * - `mode: 'validate'` (padrão): o servidor refaz a consulta com os alvos onde o jogador diz que os viu,
   *   se essa posição estiver a até `tolerance` do caminho real do alvo (entre o snapshot que ele tinha e o
   *   tick do input). Vale para qualquer entidade; confia no cliente dentro da tolerância.
   * - `mode: 'rewind'`: o servidor volta as entidades dos outros jogadores (`NetOwner`) para onde estavam no
   *   tick que o atirador desenhava (a interpolação manda esse tick com o input) e ignora o que o cliente diz.
   *   Sem janela para inventar acerto; só vale para o que é desenhado no passado (`NetOwner` view 'past').
   * - `maxTicks`: o mais longe que volta no tempo (padrão 30 = 0,5 s a 60 Hz). `tolerance`: 32 px / 1 m.
   */
  lagCompensation?: { mode?: 'validate' | 'rewind'; maxTicks?: number; tolerance?: { px?: number; m?: number } } | false;
}

/** Limites do que o servidor aceita de um cliente por tick (entrada não confiável). */
const MAX_HIT_QUERIES = 16;
const MAX_HITS_PER_QUERY = 32;
const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const validClaim = (h: any) => h && typeof h.entity === 'string' && h.at && finite(h.at.x) && finite(h.at.y) && finite(h.at.z);
function validKeyed(v: unknown): v is Record<string, HitClaim[]> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const entries = Object.entries(v);
  return entries.length <= 64 && entries.every(([k, q]) => k.length <= 64 && Array.isArray(q) && q.length <= MAX_HITS_PER_QUERY && q.every(validClaim));
}
function validHits(v: unknown): v is HitClaim[][] {
  return Array.isArray(v) && v.length <= MAX_HIT_QUERIES && v.every((q) => Array.isArray(q) && q.length <= MAX_HITS_PER_QUERY
    && q.every((h) => h && typeof h.entity === 'string' && h.at && finite(h.at.x) && finite(h.at.y) && finite(h.at.z)));
}

/** Menor distância de `p` à linha que passa pelas posições, em ordem. */
function distanceToPath(p: Vec3, path: Position[]): number {
  let best = Infinity;
  for (let i = 0; i < path.length; i++) {
    const a = path[i]!, b = path[i + 1] ?? a;
    const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
    const l2 = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z;
    const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y + (p.z - a.z) * ab.z) / l2)) : 0;
    best = Math.min(best, Math.hypot(p.x - (a.x + ab.x * t), p.y - (a.y + ab.y * t), p.z - (a.z + ab.z * t)));
  }
  return best;
}

interface Connection {
  link: Link;
  player: string | null;
  profile: Record<string, unknown>;
  queue: Array<{ tick: number; values: Record<string, InputValue>; snap: number; view?: number; hits?: HitClaim[][]; keyed?: Record<string, HitClaim[]> }>;
  /** Acertos com nome (projéteis) dos inputs aplicados neste tick. */
  keyed: Record<string, HitClaim[]>;
  /** Acertos que o jogador viu nos inputs aplicados neste tick (consumidos em ordem pelas consultas com `by`). */
  claims: HitClaim[][];
  /** Janela do que ele via: do snapshot que tinha até o tick do input. */
  view: { from: number; to: number };
  /** Tick (fracionário) em que o jogador desenhava os outros no último input aplicado; -1 sem interpolação. */
  viewAt: number;
  ack: number;
  latest: number;
  /** Último snapshot que o cliente confirmou ter inteiro. */
  snap: number;
  /** Inputs deste jogador que chegaram tarde (painel de debug do cliente). */
  late: number;
}

export interface NetServer {
  /** `profile`: perfil já validado (o hub valida pelo `profile` da sala); vai em `NetPlayerJoined` e é guardado para a volta. */
  connect(link: Link, profile?: Record<string, unknown>): void;
  /** Um tick: lê mensagens, aplica inputs do tick, roda a simulação, manda snapshot. */
  tick(): void;
  /** Jogadores na sala, inclusive os que caíram e ainda podem voltar (a vaga é deles). */
  readonly players: string[];
  /** Os que caíram e estão no tempo de tolerância. */
  readonly away: string[];
  /**
   * Acaba já a tolerância de um jogador que caiu: a vaga é liberada e ele sai da sala (`NetPlayerLeft`), como se o tempo
   * tivesse passado. Para o jogo dar a vaga a quem acabou de chegar. Quem voltar depois com o token recebe `rejoin-expired`.
   * Devolve false se ele não estava em espera.
   */
  release(player: string): boolean;
  /** `full` / `deltas`: snapshots mandados inteiros ou por diferença. `hitsAccepted`/`hitsRejected`: posições vistas pelos jogadores que a lag compensation aceitou ou recusou. */
  readonly stats: { lateInputs: number; snapshots: number; full: number; deltas: number; hitsAccepted: number; hitsRejected: number };
}

export function createNetServer(world: World, opts: NetServerOptions = {}): NetServer {
  const every = opts.snapshotEvery ?? NET_DEFAULTS.snapshotEvery;
  const conns: Connection[] = [];
  const stats = { lateInputs: 0, snapshots: 0, full: 0, deltas: 0, hitsAccepted: 0, hitsRejected: 0 };
  const lag = opts.lagCompensation === false ? null : { rewind: opts.lagCompensation?.mode === 'rewind', maxTicks: opts.lagCompensation?.maxTicks ?? NET_DEFAULTS.lagCompensation.maxTicks, px: opts.lagCompensation?.tolerance?.px ?? NET_DEFAULTS.lagCompensation.tolerance.px, m: opts.lagCompensation?.tolerance?.m ?? NET_DEFAULTS.lagCompensation.tolerance.m };
  const trail = new Map<number, Map<string, Position>>(); // tick → posições (o caminho real de cada alvo)
  if (lag) {
    trail.set(world.frame, positions(world));
    world.hitAuthority = {
      resolve(w, by, query, key) {
        const c = conns.find((x) => x.player === by);
        if (lag.rewind) {
          if (!c || c.viewAt < 0) return query(new Map());
          return query(rewound(by, Math.max(w.frame - lag.maxTicks, Math.min(c.viewAt, w.frame))));
        }
        const claim = key !== undefined ? c?.keyed[key] : c?.claims.shift();
        if (!c || !claim) return query(new Map());
        const overrides = new Map<string, Vec3>();
        const from = Math.max(c.view.from - 1, w.frame - lag.maxTicks);
        const to = Math.min(c.view.to + 1, w.frame);
        for (const h of claim) {
          const path: Position[] = [];
          for (let f = from; f <= to; f++) { const p = trail.get(f)?.get(h.entity); if (p) path.push(p); }
          if (path.length && distanceToPath(h.at, path) <= (path[0]!.m ? lag.m : lag.px)) { overrides.set(h.entity, h.at); stats.hitsAccepted++; }
          else stats.hitsRejected++;
        }
        return query(overrides);
      },
    };
  }
  // Posições das entidades dos outros jogadores (não de `by`) no tick fracionário `at`, pelo rastro do servidor.
  const rewound = (by: string, at: number) => {
    const out = new Map<string, Vec3>();
    const Owner = componentById('NetOwner');
    const a = trail.get(Math.floor(at)), b = trail.get(Math.ceil(at)) ?? a;
    if (!a || !Owner) return out;
    const k = at - Math.floor(at);
    for (const [id, p] of a) {
      if (!world.exists(id)) continue;
      const e = world.entity(id);
      if (!e.has(Owner)) continue;
      const net = e.read(Owner) as { player: string; view?: string };
      if (net.player === by || net.view === 'present') continue;
      const q = b?.get(id) ?? p;
      out.set(id, { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k, z: p.z + (q.z - p.z) * k });
    }
    return out;
  };
  const history = new Map<number, NetState>();
  let next = 1;
  let lastSnapshot = 0;
  const tokens = new Map<string, string>(); // jogador → token
  const profiles = new Map<string, Record<string, unknown>>(); // jogador → perfil (vale na volta com o token)
  const away = new Map<string, number>(); // jogador → tick em que perde a vaga
  const grace = opts.reconnectGraceTicks ?? 600;
  const token = () => globalThis.crypto.randomUUID();
  const send = (c: Connection, m: ServerMessage) => c.link.send(m);

  function read(c: Connection) {
    for (const raw of c.link.receive()) {
      const m = raw as ClientMessage;
      if (m.t === 'hello') {
        if (c.player) continue;
        if (m.protocol !== PROTOCOL || (opts.version && m.version !== opts.version)) {
          send(c, { t: 'reject', code: 'version-mismatch', message: `server runs version ${opts.version ?? '?'} (protocol ${PROTOCOL}), client sent ${m.version} (protocol ${m.protocol}); reload the page to update` });
          c.link.close();
          continue;
        }
        const back = m.token ? [...tokens].find(([p, tk]) => tk === m.token && away.has(p))?.[0] : undefined;
        if (back) {
          // Voltou a tempo: mesmo id, mesmo lutador, mesmo placar.
          away.delete(back);
          c.player = back;
          send(c, { t: 'welcome', player: back, tick: world.frame, tickRate: world.tickRate, token: tokens.get(back)!, rejoined: true });
          world.inject(NetPlayerBack, { player: back, profile: profiles.get(back) ?? {} });
          continue;
        }
        if (m.token) {
          // Token de uma vaga que já expirou: volta para o lobby (a conexão continua) em vez de virar outro jogador.
          send(c, { t: 'reject', code: 'rejoin-expired', message: 'your seat in this room expired; pick a room again' });
          conns.splice(conns.indexOf(c), 1);
          const rest = c.link.receive();
          if (opts.onRelease) opts.onRelease(rest.length ? prefixed(c.link, rest) : c.link); else c.link.close();
          return;
        }
        if (conns.filter((x) => x.player).length + away.size >= (opts.maxPlayers ?? 8)) {
          send(c, { t: 'reject', code: 'room-full', message: `room is full (${opts.maxPlayers ?? 8} players)` });
          c.link.close();
          continue;
        }
        c.player = `p${next++}`;
        tokens.set(c.player, token());
        profiles.set(c.player, c.profile);
        send(c, { t: 'welcome', player: c.player, tick: world.frame, tickRate: world.tickRate, token: tokens.get(c.player)!, rejoined: false });
        world.inject(NetPlayerJoined, { player: c.player, profile: c.profile });
      } else if (m.t === 'leave' && c.player) {
        // Saiu de propósito: vaga liberada na hora; a conexão volta para o lobby.
        world.inject(NetPlayerLeft, { player: c.player });
        tokens.delete(c.player);
        profiles.delete(c.player);
        conns.splice(conns.indexOf(c), 1);
        const rest = c.link.receive();
        opts.onRelease?.(rest.length ? prefixed(c.link, rest) : c.link);
        return;
      } else if (m.t === 'ping' && typeof m.id === 'number') {
        send(c, { t: 'pong', id: m.id, late: c.late });
      } else if (m.t === 'input' && c.player && Number.isInteger(m.tick)) {
        // `prev`: repetição dos ticks anteriores (canal sem garantia). Tick já aplicado ou já na fila é ignorado.
        for (const f of [...(Array.isArray(m.prev) ? m.prev.slice(0, 8) : []), m]) {
          if (!f || !Number.isInteger(f.tick) || typeof f.values !== 'object' || f.values === null) continue;
          if (f.tick <= c.ack || c.queue.some((q) => q.tick === f.tick)) continue;
          c.queue.push({ tick: f.tick, values: f.values, snap: typeof m.snap === 'number' ? m.snap : -1, ...(finite(f.view) && (f.view as number) >= 0 ? { view: f.view as number } : {}), ...(validHits(f.hits) ? { hits: f.hits } : {}), ...(validKeyed(f.keyed) ? { keyed: f.keyed } : {}) });
          c.latest = Math.max(c.latest, f.tick);
        }
        if (typeof m.snap === 'number') c.snap = m.snap < 0 ? -1 : Math.max(c.snap, m.snap); // -1: o cliente perdeu a base e pede o estado completo
      }
    }
  }

  /** Inputs com tick ≤ agora: o último valor vence; botão apertado em algum deles vira `press` (não perde o tiro). */
  function apply(c: Connection) {
    const due = c.queue.filter((q) => q.tick <= world.frame).sort((a, b) => a.tick - b.tick);
    if (!due.length) return;
    c.queue = c.queue.filter((q) => q.tick > world.frame);
    if (due.length > 1 || due[0]!.tick < world.frame) { const late = due.filter((q) => q.tick < world.frame).length; stats.lateInputs += late; c.late += late; }
    const last = due.at(-1)!.values;
    for (const [action, value] of Object.entries(last)) {
      try {
        if (value === false && due.some((q) => q.values[action] === true)) world.input.press(action, c.player!);
        else world.input.set(action, value, c.player!); // o buffer valida e recorta: cliente não manda valor impossível
      } catch { /* ação desconhecida ou valor inválido: ignora a ação, não derruba a sala */ }
    }
    c.ack = Math.max(c.ack, due.at(-1)!.tick);
    c.claims = due.flatMap((q) => q.hits ?? []);
    c.keyed = Object.assign({}, ...due.map((q) => q.keyed ?? {}));
    // O que o jogador via: o snapshot mais novo que tinha, ou o tick em que desenhava os outros (interpolação, no passado).
    const snaps = due.map((q) => (q.view !== undefined && q.view >= 0 ? Math.min(Math.floor(q.view), q.snap >= 0 ? q.snap : q.view) : q.snap)).filter((x) => x >= 0);
    const seen = due.at(-1)!.view;
    if (seen !== undefined) c.viewAt = seen;
    c.view = { from: snaps.length ? Math.min(...snaps) : due.at(-1)!.tick, to: due.at(-1)!.tick };
  }

  return {
    connect(link, profile = {}) {
      conns.push({ link, player: null, profile, queue: [], ack: -1, latest: -1, snap: -1, late: 0, claims: [], keyed: {}, view: { from: 0, to: 0 }, viewAt: -1 });
    },
    tick() {
      for (const c of [...conns]) {
        if (c.link.closed) {
          conns.splice(conns.indexOf(c), 1);
          if (c.player) {
            // Caiu: fica na sala parado (input zerado) esperando voltar com o token.
            away.set(c.player, world.frame + grace);
            world.input.restoreLive({ values: {}, taps: [] }, c.player);
            world.inject(NetPlayerAway, { player: c.player });
          }
          continue;
        }
        read(c);
      }
      for (const [p, until] of [...away]) if (world.frame >= until) { away.delete(p); tokens.delete(p); profiles.delete(p); world.inject(NetPlayerLeft, { player: p }); }
      for (const c of conns) if (c.player) apply(c);
      world.step(1);
      for (const c of conns) { c.claims = []; c.keyed = {}; } // o que não foi usado neste tick não vale para o próximo
      if (lag) {
        trail.set(world.frame, positions(world));
        for (const f of trail.keys()) if (f < world.frame - lag.maxTicks - 2) trail.delete(f);
      }
      if (world.frame % every === 0) {
        const state = world.netState();
        // Eventos do intervalo (menos os internos da física e dos resources): o cliente toca o som do tiro dos outros.
        const eventsSince = (since: number) => world.observe({ entityIds: [], sinceFrame: since }).events
          .filter((e) => !e.name.startsWith('physics.') && e.name !== 'resource.op')
          .map(({ frame, name, payload }) => ({ frame, name, payload }));
        const events = eventsSince(lastSnapshot);
        // Canal sem garantia: o snapshot pode se perder, então vão os eventos desde o último que o cliente confirmou (ele descarta repetidos).
        const sinceAck = new Map<number, RemoteEvent[]>();
        const eventsFor = (c: Connection) => {
          if (!c.link.datagrams || c.snap < 0) return events;
          const since = Math.max(c.snap, world.frame - HISTORY_TICKS);
          if (!sinceAck.has(since)) sinceAck.set(since, eventsSince(since));
          return sinceAck.get(since)!;
        };
        lastSnapshot = world.frame;
        stats.snapshots++;
        history.set(world.frame, state);
        for (const t of history.keys()) if (t < world.frame - HISTORY_TICKS) history.delete(t);
        // Diferença contra o último snapshot que cada cliente confirmou (calculada uma vez por base); sem base, o estado completo.
        const deltas = new Map<number, NetDelta>();
        for (const c of conns) {
          if (!c.player) continue;
          const base = history.get(c.snap);
          const head = { t: 'snapshot' as const, tick: world.frame, ack: c.ack, buffer: c.latest - world.frame, events: eventsFor(c) };
          const unreliable = { reliable: false }; // perdido, o próximo vem contra a última base confirmada
          if (!base || c.snap >= world.frame) { c.link.send({ ...head, state }, unreliable); stats.full++; continue; }
          if (!deltas.has(c.snap)) deltas.set(c.snap, diffState(c.snap, base, state));
          c.link.send({ ...head, delta: deltas.get(c.snap)! }, unreliable);
          stats.deltas++;
        }
      }
    },
    get players() { return [...conns.filter((c) => c.player).map((c) => c.player!), ...away.keys()]; },
    get away() { return [...away.keys()]; },
    release(player) {
      if (!away.has(player)) return false;
      away.delete(player);
      tokens.delete(player);
      profiles.delete(player);
      world.inject(NetPlayerLeft, { player });
      return true;
    },
    stats,
  };
}
