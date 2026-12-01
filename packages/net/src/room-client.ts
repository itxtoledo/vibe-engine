/**
 * Cliente com lobby: antes de entrar, o jogo roda a cena de lobby local e pede
 * coisas por eventos (`NetListRooms`, `NetJoinRoom`); as respostas voltam como
 * eventos (`NetRoomsListed`, `NetFailed`). Ao entrar, abre a cena da sala com os
 * mesmos params do servidor e vira um `NetClient` (predição + reconciliação),
 * que emite `NetJoined` no primeiro tick.
 *
 * Reconexão: se a conexão cai na sala, o jogo segue rodando localmente e o
 * cliente reconecta sozinho com o token (mesmo jogador, mesmo placar). `NetLeaveRoom`
 * sai da sala e volta para a cena de lobby. A sessão (sala + token) pode ser
 * guardada (sessionStorage no browser) para voltar depois de um F5.
 */
import { LOCAL_PLAYER, createEventFeed, type World } from '@vibe-engine/core';
import { PROTOCOL, prefixed, type Link, type ServerMessage } from './protocol.ts';
import { createNetClient, type NetClient, type NetClientOptions } from './client.ts';
import { NetConnection, NetFailed, NetJoinRoom, NetJoined, NetLeaveRoom, NetListRooms, NetRoomsListed } from './room.ts';

export interface RoomSession { room: string; token: string }

export interface RoomClientOptions extends NetClientOptions {
  /** Projeto sem lobby: entra direto (ex.: `{ type: 'default' }`). */
  autoJoin?: { type?: string };
  /** Nova conexão quando a atual cai (sem isto, cair é o fim). */
  reconnect?: () => Promise<Link>;
  /** Cena de lobby para onde `NetLeaveRoom` (ou uma volta recusada) leva. Sem isto, fica na cena da sala. */
  lobbyScene?: string;
  /** Onde guardar sala + token entre recarregamentos da página. */
  session?: { load(): RoomSession | null; save(s: RoomSession | null): void };
  /** Tentativas de reconexão (uma a cada 500 ms). Padrão 20 (10 s, o tempo que o servidor guarda a vaga). */
  reconnectAttempts?: number;
  /** Perfil mandado ao entrar quando o pedido não traz um (`NetJoinRoom({ profile })` vence). */
  profile?: Record<string, unknown>;
}

export interface RoomClient {
  /** Um passo do relógio fixo: lobby (cena local), sala (`NetClient.tick`) ou reconectando (cena segue local). */
  tick(): void;
  readonly phase: 'lobby' | 'joining' | 'room' | 'reconnecting';
  readonly net: NetClient | null;
  /** Pedidos diretos (o mesmo que emitir os eventos). */
  listRooms(): void;
  join(request: { room?: string; type?: string; create?: { type: string; name?: string; rules?: Record<string, unknown> }; profile?: Record<string, unknown> }): void;
  leave(): void;
  /** Derruba a conexão atual (testes e agentes: simular queda de rede; a reconexão segue o fluxo normal). */
  dropConnection(): void;
}

type JoinRequest = Parameters<RoomClient['join']>[0] & { rejoin?: RoomSession };

export function createRoomClient(world: World, firstLink: Link, opts: RoomClientOptions = {}): RoomClient {
  let link = firstLink;
  let phase: RoomClient['phase'] = 'lobby';
  let net: NetClient | null = null;
  let room: Extract<ServerMessage, { t: 'joined' }> | null = null;
  let session: RoomSession | null = opts.session?.load() ?? null;
  let announced = false;
  let rejoining = false;
  const feed = createEventFeed();
  const version = opts.version ?? '';
  const save = (s: RoomSession | null) => { session = s; opts.session?.save(s); };
  const send = (r: JoinRequest) => link.send({ t: 'join', protocol: PROTOCOL, version, ...r });
  const listRooms = () => link.send({ t: 'rooms' });
  const join: RoomClient['join'] = (r) => { if (phase === 'lobby') send(r.profile || !opts.profile ? r : { ...r, profile: opts.profile }); };

  const toLobby = async (why?: { code: string; message: string }) => {
    net = null;
    room = null;
    save(null);
    world.localPlayer = LOCAL_PLAYER;
    if (opts.lobbyScene) await world.start(opts.lobbyScene);
    phase = 'lobby';
    if (why) world.inject(NetFailed, why);
  };

  // Voltar depois de um F5: a sessão guardada leva direto para a mesma sala.
  if (session) { rejoining = true; send({ rejoin: session }); } else if (opts.autoJoin) join(opts.autoJoin);

  const reconnect = async () => {
    phase = 'reconnecting';
    net = null;
    world.inject(NetConnection, { status: 'reconnecting' });
    for (let i = 0; i < (opts.reconnectAttempts ?? 20); i++) {
      try {
        link = await opts.reconnect!();
        rejoining = true;
        phase = 'lobby'; // o 'joined' chega pelo caminho normal
        send({ rejoin: session! });
        return;
      } catch { await new Promise((r) => setTimeout(r, 500)); }
    }
    world.inject(NetConnection, { status: 'lost' });
    await toLobby({ code: 'connection-lost', message: 'could not reconnect to the server' });
  };

  const enterRoom = (m: Extract<ServerMessage, { t: 'joined' }>, rest: unknown[]) => {
    const same = rejoining && room?.room.id === m.room.id && world.sceneIds.length > 0;
    room = m;
    phase = 'joining';
    // Mesma cena e params que o servidor usou (setup igual dos dois lados). Voltando para a mesma sala, a cena já está aberta.
    const ready = same ? Promise.resolve() : world.start(m.scene, m.params);
    void ready.then(() => {
      net = createNetClient(world, prefixed(link, rest), { ...opts, ...(rejoining && session ? { token: session.token } : {}) });
      phase = 'room';
      announced = false;
    }, (err: Error) => { void toLobby({ code: 'room-failed', message: err.message }); });
  };

  function leave() {
    if (phase !== 'room') return;
    link.send({ t: 'leave' });
    phase = 'joining';
    void toLobby();
  }

  return {
    tick() {
      if (phase === 'joining') return;
      if (phase === 'reconnecting') { world.step(1); return; } // o jogo segue local; o servidor corrige ao voltar
      if (phase === 'room') {
        if (link.closed && opts.reconnect && session) { void reconnect(); return; }
        net!.tick();
        if (net!.rejected) { const why = net!.rejected; rejoining = false; void toLobby(why); return; } // ex.: vaga expirada
        if (!announced && net!.player) {
          announced = true;
          save({ room: room!.room.id, token: net!.token });
          if (rejoining) world.inject(NetConnection, { status: 'connected' });
          else world.inject(NetJoined, { room: room!.room, player: net!.player });
          rejoining = false;
        }
        for (const e of feed(world)) if (e.name === NetLeaveRoom.id) leave();
        return;
      }
      const msgs = link.receive();
      for (let i = 0; i < msgs.length; i++) {
        const m = msgs[i] as ServerMessage;
        if (m.t === 'rooms') world.inject(NetRoomsListed, { rooms: m.rooms, types: m.types });
        else if (m.t === 'reject') {
          if (rejoining) { rejoining = false; void toLobby({ code: m.code, message: m.message }); return; } // a sala fechou ou a vaga expirou
          world.inject(NetFailed, { code: m.code, message: m.message });
        } else if (m.t === 'joined') return enterRoom(m, msgs.slice(i + 1));
      }
      world.step(1);
      for (const e of feed(world)) {
        if (e.name === NetListRooms.id) listRooms();
        else if (e.name === NetJoinRoom.id) join(e.payload as Parameters<RoomClient['join']>[0]);
      }
    },
    get phase() { return phase; },
    get net() { return net; },
    listRooms,
    join,
    leave,
    dropConnection: () => link.close(),
  };
}
