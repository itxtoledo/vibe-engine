/** Mensagens cliente ↔ servidor (RFC-004, perfil realtime-authoritative). JSON; o transporte é trocável. */
import type { HitClaim, InputValue, NetState } from '@vibe-engine/core';
import type { RoomInfo, RoomParams } from './room.ts';
import type { NetDelta } from './delta.ts';

export const PROTOCOL = 1;

export type ClientMessage =
  /** `token`: voltar como o mesmo jogador depois de cair (dado no welcome). */
  | { t: 'hello'; protocol: number; version: string; token?: string }
  /** Sair da sala e voltar ao lobby (a conexão continua). */
  | { t: 'leave' }
  // Lobby (antes de entrar numa sala).
  | { t: 'rooms' }
  /** `profile`: JSON pequeno do jogador (nome...), validado pelo servidor; ignorado no `rejoin` (o servidor guarda o da entrada). */
  | { t: 'join'; protocol: number; version: string; room?: string; type?: string; create?: { type: string; name?: string; rules?: Record<string, unknown> }; rejoin?: { room: string; token: string }; profile?: Record<string, unknown> }
  /** Input amostrado de um tick do cliente (o cliente roda à frente do servidor). */
  /** `snap`: último snapshot que o cliente tem inteiro (base para a diferença; -1 = mande o estado completo). */
  /** `hits`: o que o jogador viu acertar neste tick (uma lista por consulta com `by`, em ordem) — lag compensation. */
  /** `view`: tick do servidor (fracionário) em que os outros jogadores estavam desenhados (interpolação): a lag compensation volta até ali. */
  /** `prev`: os inputs dos ticks anteriores de novo (redundância: no canal sem garantia, um pacote perdido não perde input). */
  | { t: 'input'; tick: number; values: Record<string, InputValue>; snap?: number; hits?: HitClaim[][]; keyed?: Record<string, HitClaim[]>; view?: number; prev?: InputFrame[] }
  /** Medida de ping: o servidor devolve o mesmo `id` na hora. */
  | { t: 'ping'; id: number };

export type ServerMessage =
  /** Resposta ao ping. `late`: inputs deste jogador que chegaram depois do tick deles (o que mais parece perda numa conexão confiável). */
  | { t: 'pong'; id: number; late: number }
  | { t: 'welcome'; player: string; tick: number; tickRate: number; token: string; rejoined: boolean }
  | { t: 'reject'; code: 'version-mismatch' | 'room-full' | 'room-not-found' | 'rules-invalid' | 'profile-invalid' | 'room-failed' | 'rejoin-expired'; message: string }
  | { t: 'rooms'; rooms: RoomInfo[]; types: Array<{ type: string; maxPlayers: number; rules: Record<string, unknown> }> }
  /** Entrou: a cena e os params da sala (o cliente abre a mesma cena com os mesmos params antes do hello). */
  | { t: 'joined'; room: RoomInfo; scene: string; params: RoomParams }
  /**
   * Estado oficial depois do tick `tick - 1`. `ack`: último tick de input deste
   * jogador aplicado. `buffer`: quantos ticks de input dele o servidor tem na
   * fila (o cliente ajusta o quanto roda à frente para manter isso em ~2).
   */
  /** `state` completo ou `delta` contra um snapshot que o cliente confirmou. */
  | { t: 'snapshot'; tick: number; ack: number; buffer: number; state?: NetState; delta?: NetDelta; events?: RemoteEvent[] };

/** Um tick de input do cliente (também o que vai repetido em `prev`). */
export interface InputFrame { tick: number; values: Record<string, InputValue>; hits?: HitClaim[][]; keyed?: Record<string, HitClaim[]>; view?: number }

/** Evento que o servidor simulou desde o snapshot anterior (som e partículas de ações dos outros). */
export interface RemoteEvent { frame: number; name: string; payload: unknown }

/**
 * Um lado de uma conexão (WebSocket, loopback, WebTransport). Por padrão tudo chega, em ordem.
 * Com `datagrams`, `send(m, { reliable: false })` vai pelo canal sem garantia: pode se perder ou
 * chegar fora de ordem, mas não segura as mensagens de trás (input e snapshot vão assim).
 */
export interface Link {
  send(message: unknown, opts?: { reliable?: boolean }): void;
  /** Tem canal sem garantia (datagramas). Sem isto, `reliable: false` é ignorado (tudo em ordem). */
  readonly datagrams?: boolean;
  /** Mensagens que chegaram desde a última chamada. */
  receive(): unknown[];
  close(): void;
  readonly closed: boolean;
}

/** O mesmo link, mas devolvendo primeiro mensagens que já foram lidas (troca de dono no meio do caminho: lobby → sala). */
export function prefixed(link: Link, first: unknown[]): Link {
  const queue = [...first];
  return { send: (m, o) => link.send(m, o), receive: () => [...queue.splice(0), ...link.receive()], close: () => link.close(), get closed() { return link.closed; }, get datagrams() { return link.datagrams === true; } };
}
