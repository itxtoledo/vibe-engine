/**
 * Salas (RFC-004): tipos de sala em `src/*.room.ts`, cada um com cena, limite de
 * jogadores e regras validadas por schema. O servidor roda várias instâncias por
 * processo; o lobby é código do jogo (cena comum) que conversa por eventos.
 */
import { cleanText, createFromFields, defineEvent, type Fields, type InferFields } from '@vibe-engine/core';

/** Tamanho máximo do perfil que o cliente manda ao entrar (JSON). */
export const MAX_PROFILE_BYTES = 1024;

export interface RoomDef<R extends Fields = Fields, P extends Fields = Fields> {
  readonly id: string;
  readonly scene: string;
  readonly maxPlayers: number;
  readonly rules: R;
  /** Quantas salas deste tipo ficam sempre abertas (mesmo vazias). Padrão 1. */
  readonly open: number;
  /** Nome padrão das salas criadas sem nome. */
  readonly name: string;
  /** Regras completas (defaults + valores), ou erro com o campo. */
  resolveRules(values?: Partial<InferFields<R>>): InferFields<R>;
  /** Schema do perfil do jogador (`{ name: t.string({ maxLength: 16 }) }`); null = qualquer JSON pequeno. */
  readonly profile: P | null;
  /**
   * Perfil que veio do cliente (não confiável) → perfil limpo: objeto JSON de até
   * `MAX_PROFILE_BYTES`; com schema, textos sem caracteres de controle, sem espaço
   * nas pontas e cortados no `maxLength` (vazio = default), depois validado e completado
   * como as regras. Lança com o campo.
   */
  resolveProfile(values: unknown): Record<string, unknown>;
}

const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function defineRoom<R extends Fields, P extends Fields = Fields>(id: string, spec: { scene: string; maxPlayers: number; rules?: R; profile?: P; open?: number; name?: string }): RoomDef<R, P> {
  if (!ID.test(id)) throw new Error(`defineRoom: id '${id}' must be kebab-case (ex.: 'arena')`);
  if (!Number.isInteger(spec.maxPlayers) || spec.maxPlayers < 1) throw new Error(`defineRoom('${id}'): maxPlayers must be a positive integer`);
  const rules = (spec.rules ?? {}) as R;
  return {
    id, scene: spec.scene, maxPlayers: spec.maxPlayers, rules, open: spec.open ?? 1, name: spec.name ?? id,
    resolveRules: (values) => createFromFields(rules, values, `room '${id}' rules`),
    profile: spec.profile ?? null,
    resolveProfile: (values) => resolveProfile(spec.profile ?? null, values, `room '${id}' profile`),
  };
}

function resolveProfile(fields: Fields | null, values: unknown, path: string): Record<string, unknown> {
  if (values === undefined || values === null) values = {};
  if (typeof values !== 'object' || Array.isArray(values)) throw new Error(`${path}: expected an object, got ${Array.isArray(values) ? 'array' : typeof values}`);
  const json = JSON.stringify(values);
  if (json.length > MAX_PROFILE_BYTES) throw new Error(`${path}: too big (${json.length} bytes, max ${MAX_PROFILE_BYTES})`);
  const plain = JSON.parse(json) as Record<string, unknown>; // só JSON: sem protótipo, função ou undefined
  if (!fields) return plain;
  for (const [k, f] of Object.entries(fields)) {
    const v = plain[k];
    if (f.kind !== 'string' || typeof v !== 'string') continue;
    const max = typeof f.options.maxLength === 'number' ? f.options.maxLength : Infinity;
    const clean = cleanText(cleanText(v, Infinity).trim(), max).trim();
    if (clean) plain[k] = clean; else delete plain[k];
  }
  return createFromFields(fields, plain, path) as Record<string, unknown>;
}

/** O que o lobby vê de cada sala aberta. */
export interface RoomInfo {
  id: string;
  type: string;
  name: string;
  players: number;
  maxPlayers: number;
  rules: Record<string, unknown>;
}

/** O que a cena da sala recebe em `params` (igual no servidor e no cliente). */
export interface RoomParams<R = Record<string, unknown>> {
  room: { id: string; type: string; name: string };
  rules: R;
}

// Pedidos do jogo (emitidos por systems do lobby; o runtime de rede atende fora do tick).
export const NetListRooms = defineEvent<Record<string, never>>('net.list-rooms');
/** `profile`: JSON pequeno do jogador (ex.: `{ name }`), validado pelo `profile` da sala e entregue em `NetPlayerJoined`. */
export const NetJoinRoom = defineEvent<{ room?: string; type?: string; create?: { type: string; name?: string; rules?: Record<string, unknown> }; profile?: Record<string, unknown> }>('net.join-room');
// Respostas (injetadas no world pelo runtime de rede).
export const NetRoomsListed = defineEvent<{ rooms: RoomInfo[]; types: Array<{ type: string; maxPlayers: number; rules: Record<string, unknown> }> }>('net.rooms-listed');
export const NetJoined = defineEvent<{ room: RoomInfo; player: string }>('net.joined');
export const NetFailed = defineEvent<{ code: string; message: string }>('net.failed');
/** Sair da sala e voltar ao lobby (emitido pelo jogo, ex.: Esc). */
export const NetLeaveRoom = defineEvent<Record<string, never>>('net.leave-room');
/** Conexão caiu e o cliente está voltando (`reconnecting`), voltou (`connected`) ou desistiu (`lost`, de volta ao lobby). */
export const NetConnection = defineEvent<{ status: 'reconnecting' | 'connected' | 'lost' }>('net.connection');
