/**
 * Várias salas num processo (RFC-004). Conexões começam no lobby (listar, entrar,
 * criar); ao entrar, o link passa para o `NetServer` da sala. Cada sala tem o
 * próprio World, criado com `{ room, rules }` nos params da cena. Sala vazia
 * fecha depois de um tempo, menos as `open` de cada tipo. Sem Node: testável com loopback.
 */
import type { World } from '@vibe-engine/core';
import { PROTOCOL, prefixed, type ClientMessage, type Link, type ServerMessage } from './protocol.ts';
import { createNetServer, type NetServer, type NetServerOptions } from './server.ts';
import type { RoomDef, RoomInfo, RoomParams } from './room.ts';

export interface RoomHubOptions {
  rooms: RoomDef<any>[];
  createWorld: (def: RoomDef<any>, params: RoomParams) => Promise<World>;
  version?: string;
  snapshotEvery?: number;
  lagCompensation?: NetServerOptions['lagCompensation'];
  /** Ticks vazia até fechar (salas além das `open`). Padrão 30 s a 60 Hz. */
  emptyTicks?: number;
  /**
   * Quem caiu tem a vaga guardada por alguns segundos para voltar com o token. Com isto, quem chega sem token e só encontra
   * a sala cheia por causa de alguém que caiu fica com a vaga dele (a tolerância existe para quem volta, não para trancar a
   * sala), e a lista de salas não conta quem caiu. Padrão false: a vaga fica até a tolerância acabar.
   */
  yieldAwaySeats?: boolean;
}

interface Instance {
  id: string;
  def: RoomDef<any>;
  name: string;
  rules: Record<string, unknown>;
  net: NetServer | null;
  pending: Array<{ link: Link; rest: unknown[]; profile?: Record<string, unknown> }>;
  empty: number;
  failed: string | null;
  /** Uma das `open` do tipo: nunca fecha. */
  fixed: boolean;
}

export interface RoomHub {
  connect(link: Link): void;
  tick(): void;
  rooms(): RoomInfo[];
  /** Espera as salas fixas (`open`) estarem prontas. */
  ready(): Promise<void>;
  /** World de uma sala (testes e agentes). */
  world(roomId: string): World | null;
}

export function createRoomHub(opts: RoomHubOptions): RoomHub {
  const instances: Instance[] = [];
  const worlds = new Map<string, World>();
  const lobby: Link[] = [];
  const counters = new Map<string, number>();
  const creating: Promise<void>[] = [];
  const send = (link: Link, m: ServerMessage) => link.send(m);
  const info = (r: Instance): RoomInfo => ({ id: r.id, type: r.def.id, name: r.name, players: (r.net?.players.length ?? 0) - (opts.yieldAwaySeats ? r.net?.away.length ?? 0 : 0) + r.pending.length, maxPlayers: r.def.maxPlayers, rules: r.rules });
  const params = (r: Instance): RoomParams => ({ room: { id: r.id, type: r.def.id, name: r.name }, rules: r.rules });

  function create(def: RoomDef<any>, name?: string, rules?: Record<string, unknown>, fixed = false): Instance {
    const n = (counters.get(def.id) ?? 0) + 1;
    counters.set(def.id, n);
    const r: Instance = { id: `${def.id}-${n}`, def, name: name || `${def.name} ${n}`, rules: def.resolveRules(rules) as Record<string, unknown>, net: null, pending: [], empty: 0, failed: null, fixed };
    instances.push(r);
    creating.push(opts.createWorld(def, params(r)).then((world) => {
      worlds.set(r.id, world);
      r.net = createNetServer(world, { maxPlayers: def.maxPlayers, onRelease: (link) => lobby.push(link), ...(opts.version !== undefined ? { version: opts.version } : {}), ...(opts.snapshotEvery ? { snapshotEvery: opts.snapshotEvery } : {}), ...(opts.lagCompensation !== undefined ? { lagCompensation: opts.lagCompensation } : {}) });
    }, (err: Error) => { r.failed = err.message; }));
    return r;
  }
  for (const def of opts.rooms) for (let i = 0; i < def.open; i++) create(def, undefined, undefined, true);

  function admit(r: Instance, link: Link, rest: unknown[], rejoin = false, profile?: Record<string, unknown>) {
    if (!rejoin && info(r).players >= r.def.maxPlayers) return send(link, { t: 'reject', code: 'room-full', message: `room '${r.name}' is full (${r.def.maxPlayers} players)` });
    // Chegou alguém novo: a vaga de quem caiu vai para ele (quem voltar depois com o token recebe `rejoin-expired`).
    if (!rejoin && opts.yieldAwaySeats && r.net) while (r.net.players.length + r.pending.length >= r.def.maxPlayers && r.net.away.length) r.net.release(r.net.away[0]!);
    lobby.splice(lobby.indexOf(link), 1);
    r.pending.push({ link, rest, ...(profile ? { profile } : {}) });
  }

  function lobbyMessage(link: Link, m: ClientMessage, rest: unknown[]) {
    if (m.t === 'rooms') {
      send(link, { t: 'rooms', rooms: instances.filter((r) => !r.failed).map(info), types: opts.rooms.map((d) => ({ type: d.id, maxPlayers: d.maxPlayers, rules: d.resolveRules() as Record<string, unknown> })) });
    } else if (m.t === 'join') {
      if (m.protocol !== PROTOCOL || (opts.version && m.version !== opts.version)) return send(link, { t: 'reject', code: 'version-mismatch', message: `server runs version ${opts.version ?? '?'} (protocol ${PROTOCOL}), client sent ${m.version} (protocol ${m.protocol}); reload the page to update` });
      if (m.rejoin) {
        // Volta depois de cair (ou de um F5): a vaga ainda é dele; quem confere o token é a sala (hello).
        const r = instances.find((x) => x.id === m.rejoin!.room && !x.failed);
        if (!r) return send(link, { t: 'reject', code: 'room-not-found', message: `room '${m.rejoin.room}' is closed` });
        return admit(r, link, rest, true);
      }
      // Perfil do jogador: validado na fronteira, antes de criar ou ocupar a sala.
      const profileFor = (def: RoomDef<any>): Record<string, unknown> | null => {
        try { return def.resolveProfile(m.profile); } catch (err) { send(link, { t: 'reject', code: 'profile-invalid', message: (err as Error).message }); return null; }
      };
      if (m.create) {
        const def = opts.rooms.find((d) => d.id === m.create!.type);
        if (!def) return send(link, { t: 'reject', code: 'room-not-found', message: `no room type '${m.create.type}' (types: ${opts.rooms.map((d) => d.id).join(', ')})` });
        const profile = profileFor(def);
        if (!profile) return;
        let r: Instance;
        try { r = create(def, m.create.name, m.create.rules); } catch (err) { return send(link, { t: 'reject', code: 'rules-invalid', message: (err as Error).message }); }
        return admit(r, link, rest, false, profile);
      }
      if (m.room) {
        const r = instances.find((x) => x.id === m.room && !x.failed);
        if (!r) return send(link, { t: 'reject', code: 'room-not-found', message: `no open room '${m.room}'` });
        const profile = profileFor(r.def);
        return profile ? admit(r, link, rest, false, profile) : undefined;
      }
      // Entrada rápida: a sala do tipo com mais gente que ainda tem vaga; senão, uma nova.
      const def = opts.rooms.find((d) => d.id === (m.type ?? opts.rooms[0]?.id));
      if (!def) return send(link, { t: 'reject', code: 'room-not-found', message: `no room type '${m.type}'` });
      const profile = profileFor(def);
      if (!profile) return;
      const open = instances.filter((x) => x.def === def && !x.failed && info(x).players < def.maxPlayers).sort((a, b) => info(b).players - info(a).players);
      admit(open[0] ?? create(def), link, rest, false, profile);
    }
  }

  return {
    connect(link) { lobby.push(link); },
    tick() {
      for (const link of [...lobby]) {
        if (link.closed) { lobby.splice(lobby.indexOf(link), 1); continue; }
        const msgs = link.receive();
        for (let i = 0; i < msgs.length; i++) {
          if (!lobby.includes(link)) break;
          lobbyMessage(link, msgs[i] as ClientMessage, msgs.slice(i + 1));
        }
      }
      for (const r of [...instances]) {
        if (r.failed) {
          for (const p of r.pending.splice(0)) send(p.link, { t: 'reject', code: 'room-failed', message: `room '${r.name}' failed to start: ${r.failed}` });
          instances.splice(instances.indexOf(r), 1);
          continue;
        }
        if (!r.net) continue;
        for (const p of r.pending.splice(0)) {
          send(p.link, { t: 'joined', room: info(r), scene: r.def.scene, params: params(r) });
          r.net.connect(prefixed(p.link, p.rest), p.profile); // o hello chega pelo mesmo link
        }
        r.net.tick();
        r.empty = r.net.players.length === 0 && r.pending.length === 0 ? r.empty + 1 : 0;
        if (!r.fixed && r.empty > (opts.emptyTicks ?? 60 * 30)) { instances.splice(instances.indexOf(r), 1); worlds.delete(r.id); }
      }
    },
    rooms: () => instances.filter((r) => !r.failed).map(info),
    ready: async () => { await Promise.all(creating); },
    world: (id) => worlds.get(id) ?? null,
  };
}
