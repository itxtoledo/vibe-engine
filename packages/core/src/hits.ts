/**
 * Lag compensation (RFC-004): consultas instantâneas (tiro hitscan, faca, soco)
 * com `by: jogador` passam por aqui. Sem rede, a consulta roda como está. Com
 * rede, o cliente anota o que o jogador viu acertar e manda junto do input; o
 * servidor refaz a mesma consulta com os alvos onde o jogador os viu, se isso
 * bater com o histórico recente deles (favorece quem atira, dentro de limites).
 * As consultas de geometria ficam no 2d/3d; este arquivo só liga as pontas.
 */
import type { World } from './world.ts';

export interface Vec3 { x: number; y: number; z: number }

/** O que uma consulta acertou: a entidade e a posição dela usada no teste (o que o jogador viu). */
export interface HitClaim { entity: string; at: Vec3 }

/** `overrides`: entidades a testar numa posição diferente da atual (onde quem atirou as viu). */
export type HitQuery<H extends HitClaim> = (overrides: ReadonlyMap<string, Vec3>) => H[];

/** Plugado pelo cliente/servidor de rede em `world.hitAuthority`. */
export interface HitAuthority {
  /** `key`: identifica a consulta entre ticks e mensagens (ex.: o id da bala); sem chave, vale a ordem das consultas no tick. */
  resolve<H extends HitClaim>(world: World, player: string, query: HitQuery<H>, key?: string): H[];
}

const NONE: ReadonlyMap<string, Vec3> = new Map();

/** Roda a consulta pela autoridade da rede (se houver e a consulta tiver `by`) ou direto. */
export function resolveHits<H extends HitClaim>(world: World, by: string | undefined, query: HitQuery<H>, key?: string): H[] {
  return by && world.hitAuthority ? world.hitAuthority.resolve(world, by, query, key) : query(NONE);
}

/**
 * Deslocamento visual entra na posição só para o jogador deste processo: ele mira no que vê
 * na tela (posição + correção suave), não na posição crua da simulação.
 */
export function seenOffset(world: World, by: string | undefined, id: string): Vec3 | undefined {
  return by !== undefined && by === world.localPlayer ? world.visualOffsets.get(id) : undefined;
}
