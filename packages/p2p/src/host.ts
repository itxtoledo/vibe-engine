/**
 * O lado de quem cria a sala: a aba roda o `RoomHub` da engine (as mesmas salas e o mesmo lobby do servidor WebSocket) e
 * aceita convidados pelo atyha. O próprio jogador do host entra no hub por um loopback sem atraso.
 */
import { hostPeers as atyhaHostPeers, type Host } from 'atyha';
import { createClock, createLoopback, type Link, type RoomHub } from '@vibe-engine/net';
import { channelLink } from './channel-link.ts';

export interface P2pHostOptions {
  hub: RoomHub;
  /** Id do jogo no atyha: separa as salas (e a lista de salas públicas) das de outros programas. Longo e aleatório. */
  app: string;
  password?: string;
  /** Mostrar esta sala na lista de salas abertas do jogo, com este nome. Sem isto, só entra quem tem o código. */
  listing?: { name: string };
  /** Pessoas conectadas ao mesmo tempo, o host incluído. */
  maxPeers: number;
  /** Servidores STUN/TURN (URLs). Padrão do atyha: o STUN público do Google. */
  iceServers?: string[];
  /** A sala abriu nos relays: o código já existe. */
  onOpen?: (code: string) => void;
  /** Só para testes: o `hostPeers` do atyha. */
  hostPeers?: typeof atyhaHostPeers;
}

export interface P2pHost {
  readonly code: string;
  /** Pessoas conectadas agora (o host incluído). */
  readonly peers: number;
  /** A conexão do jogador do próprio host com o hub (para o `createRoomClient`). */
  readonly local: Link;
  /** Chame a cada tick do hub: mantém a lista de salas públicas em dia. */
  tick(): void;
  close(): void;
}

export function startP2pHost(o: P2pHostOptions): P2pHost {
  const loop = createLoopback(createClock()); // relógio parado em 0: entrega na hora
  o.hub.connect(loop.server);
  const guests: Link[] = [];
  const open = () => guests.filter((g) => !g.closed).length;
  let listedPlayers = 1;
  const start = o.hostPeers ?? atyhaHostPeers;
  const host: Host = start({
    app: o.app,
    password: o.password ?? '',
    meta: {},
    ...(o.iceServers ? { ice: o.iceServers.map((urls) => ({ urls })) } : {}),
    ...(o.listing ? { listed: { name: o.listing.name, max: o.maxPeers, players: 1 } } : {}),
    onOpen: () => o.onOpen?.(host.code),
    admit: () => (1 + open() >= o.maxPeers ? 'sala cheia' : null),
    onPeer: (peer) => {
      const link = channelLink(peer.reliable);
      // Queda silenciosa (sem fechar o canal): a conexão acaba em 'failed'; o hub trata como saída.
      peer.pc.addEventListener('connectionstatechange', () => { if (['failed', 'closed'].includes(peer.pc.connectionState)) link.close(); });
      guests.push(link);
      o.hub.connect(link);
    },
  });
  return {
    get code() { return host.code; },
    get peers() { return 1 + open(); },
    local: loop.client,
    tick() {
      for (let i = guests.length - 1; i >= 0; i--) if (guests[i]!.closed) guests.splice(i, 1);
      if (o.listing && 1 + guests.length !== listedPlayers) { listedPlayers = 1 + guests.length; host.setListing({ players: listedPlayers }); }
    },
    close() { host.close(); for (const g of guests) g.close(); },
  };
}
