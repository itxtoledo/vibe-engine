/**
 * Consultas instantâneas 2D: raio (tiro hitscan, laser, mira) e área (faca, soco,
 * explosão). Leem o estado do ECS (Transform2D, Collider2D, Tilemap), não o Rapier:
 * valem no meio de um system, iguais no cliente e no servidor, e aceitam posições
 * trocadas (lag compensation). Com `by: jogador`, o multiplayer favorece o que esse
 * jogador viu na tela (ver `resolveHits` no core). Colliders `trigger` não contam.
 */
import { resolveHits, seenOffset, type EntityRef, type HitClaim, type Vec3, type World } from '@vibe-engine/core';
import { Collider2D, Tilemap, Transform2D } from './components.ts';

interface V2 { x: number; y: number }

interface QueryBase {
  /** Entidades que a consulta atravessa (quem atirou, a própria arma). */
  ignore?: string[];
  /** Só entidades com collider que passam aqui contam; as outras são atravessadas. Tilemaps sempre bloqueiam. */
  filter?: (e: EntityRef) => boolean;
  /** Jogador que fez a ação: no multiplayer, liga a lag compensation (vale o que ele viu, dentro de limites). */
  by?: string;
  /** Com `by`: nome estável da consulta (ex.: o id da bala, que varre o caminho a cada tick). Projéteis devem passar. */
  key?: string;
}

export interface Raycast2DOptions extends QueryBase {
  from: V2;
  /** Direção (não precisa ser unitária). */
  dir: V2;
  /** Alcance em px. */
  range: number;
}

export interface RayHit2D extends HitClaim {
  /** Ponto de entrada no collider (ou na parede). */
  point: V2;
  distance: number;
  normal: V2;
}

export interface Overlap2DOptions extends QueryBase {
  /** Centro da área. */
  at: V2;
  radius: number;
  /** Arco (faca, golpe): direção do centro do arco e meia-abertura em radianos. Sem isto, círculo inteiro. */
  dir?: V2;
  angle?: number;
  /** Parede entre o centro e o alvo protege (padrão true). */
  walls?: boolean;
}

export interface OverlapHit2D extends HitClaim {
  /** Ponto do alvo mais perto do centro da área. */
  point: V2;
  distance: number;
}

type Shape =
  | { kind: 'circle'; c: V2; r: number }
  | { kind: 'box'; c: V2; hw: number; hh: number; rot: number }
  | { kind: 'capsule'; c: V2; half: number; r: number; rot: number };

const rotate = (v: V2, a: number): V2 => (a === 0 ? v : { x: v.x * Math.cos(a) - v.y * Math.sin(a), y: v.x * Math.sin(a) + v.y * Math.cos(a) });

/** Entidades com collider sólido, com a posição usada no teste (override > tela do jogador > simulação). */
function targets(world: World, q: QueryBase, overrides: ReadonlyMap<string, Vec3>) {
  const skip = new Set(q.ignore ?? []);
  const out: Array<{ id: string; at: Vec3; shape: Shape }> = [];
  for (const e of world.query(Transform2D, Collider2D)) {
    if (skip.has(e.id)) continue;
    const col = e.read(Collider2D);
    if (col.trigger || (q.filter && !q.filter(e))) continue;
    const tr = e.read(Transform2D);
    const o = overrides.get(e.id) ?? (() => { const v = seenOffset(world, q.by, e.id); return { x: tr.x + (v?.x ?? 0), y: tr.y + (v?.y ?? 0), z: 0 }; })();
    const off = rotate(col.offset, tr.rotation);
    const c = { x: o.x + off.x, y: o.y + off.y };
    const shape: Shape = col.shape === 'circle' ? { kind: 'circle', c, r: col.radius }
      : col.shape === 'capsule' ? { kind: 'capsule', c, half: Math.max(0, col.height / 2 - col.radius), r: col.radius, rot: tr.rotation }
      : { kind: 'box', c, hw: col.width / 2, hh: col.height / 2, rot: tr.rotation };
    out.push({ id: e.id, at: { x: o.x, y: o.y, z: 0 }, shape });
  }
  return out;
}

function rayCircle(o: V2, d: V2, c: V2, r: number): { t: number; n: V2 } | null {
  const m = { x: o.x - c.x, y: o.y - c.y };
  const b = m.x * d.x + m.y * d.y;
  const cc = m.x * m.x + m.y * m.y - r * r;
  if (cc <= 0) { const len = Math.hypot(m.x, m.y) || 1; return { t: 0, n: { x: m.x / len, y: m.y / len } }; } // começa dentro
  const disc = b * b - cc;
  if (b > 0 || disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  const p = { x: o.x + d.x * t - c.x, y: o.y + d.y * t - c.y };
  return { t, n: { x: p.x / r, y: p.y / r } };
}

/** Caixa alinhada centrada na origem (slab). */
function rayAabb(o: V2, d: V2, hw: number, hh: number): { t: number; n: V2 } | null {
  let tmin = -Infinity, tmax = Infinity;
  let n: V2 = { x: 0, y: 0 };
  for (const [axis, h] of [['x', hw], ['y', hh]] as const) {
    if (Math.abs(d[axis]) < 1e-12) { if (Math.abs(o[axis]) > h) return null; continue; }
    let t1 = (-h - o[axis]) / d[axis], t2 = (h - o[axis]) / d[axis];
    const sign = t1 > t2 ? 1 : -1;
    if (t1 > t2) [t1, t2] = [t2, t1];
    if (t1 > tmin) { tmin = t1; n = axis === 'x' ? { x: sign, y: 0 } : { x: 0, y: sign }; }
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  if (tmax < 0) return null;
  return tmin < 0 ? { t: 0, n: { x: -d.x, y: -d.y } } : { t: tmin, n };
}

function rayShape(o: V2, d: V2, s: Shape): { t: number; n: V2 } | null {
  if (s.kind === 'circle') return rayCircle(o, d, s.c, s.r);
  // Caixa e cápsula: o raio vai para o espaço local (sem rotação) e a normal volta.
  const lo = rotate({ x: o.x - s.c.x, y: o.y - s.c.y }, -s.rot);
  const ld = rotate(d, -s.rot);
  let hit: { t: number; n: V2 } | null;
  if (s.kind === 'box') hit = rayAabb(lo, ld, s.hw, s.hh);
  else {
    // Cápsula = retângulo do meio ∪ dois círculos nas pontas (eixo y local).
    hit = null;
    for (const h of [rayAabb(lo, ld, s.r, s.half), rayCircle(lo, ld, { x: 0, y: -s.half }, s.r), rayCircle(lo, ld, { x: 0, y: s.half }, s.r)]) if (h && (!hit || h.t < hit.t)) hit = h;
  }
  return hit && { t: hit.t, n: rotate(hit.n, s.rot) };
}

/** Primeira célula sólida de um tilemap no caminho do raio (DDA), em px a partir de `o`. */
function rayTilemap(world: World, o: V2, d: V2, max: number): { t: number; n: V2; id: string } | null {
  let best: { t: number; n: V2; id: string } | null = null;
  for (const e of world.query(Transform2D, Tilemap)) {
    const tm = e.read(Tilemap);
    const solid = tm.layers.filter((l) => l.collides);
    if (!solid.length) continue;
    const tr = e.read(Transform2D);
    // Em unidades de tile, com o mapa na origem.
    const p = { x: (o.x - tr.x) / tm.tileWidth, y: (o.y - tr.y) / tm.tileHeight };
    const v = { x: d.x / tm.tileWidth, y: d.y / tm.tileHeight };
    const box = rayAabb({ x: p.x - tm.width / 2, y: p.y - tm.height / 2 }, v, tm.width / 2, tm.height / 2);
    if (!box || box.t > max) continue;
    let t = box.t;
    let n = box.n;
    const at = (cx: number, cy: number) => cx >= 0 && cy >= 0 && cx < tm.width && cy < tm.height && solid.some((l) => (l.tiles[cy * tm.width + cx] ?? -1) >= 0);
    const start = { x: p.x + v.x * t, y: p.y + v.y * t };
    let cx = Math.min(tm.width - 1, Math.max(0, Math.floor(start.x)));
    let cy = Math.min(tm.height - 1, Math.max(0, Math.floor(start.y)));
    const sx = Math.sign(v.x), sy = Math.sign(v.y);
    const dx = sx ? Math.abs(1 / v.x) : Infinity, dy = sy ? Math.abs(1 / v.y) : Infinity;
    let nx = sx ? t + ((sx > 0 ? cx + 1 - start.x : start.x - cx) * dx) : Infinity;
    let ny = sy ? t + ((sy > 0 ? cy + 1 - start.y : start.y - cy) * dy) : Infinity;
    while (t <= max && cx >= 0 && cy >= 0 && cx < tm.width && cy < tm.height) {
      if (at(cx, cy)) { if (!best || t < best.t) best = { t, n, id: e.id }; break; }
      if (nx < ny) { t = nx; nx += dx; cx += sx; n = { x: -sx, y: 0 }; }
      else { t = ny; ny += dy; cy += sy; n = { x: 0, y: -sy }; }
    }
  }
  return best;
}

/**
 * Raio de `from` na direção `dir` até `range` px: devolve o primeiro collider sólido ou
 * parede (tilemap) no caminho, ou null. Ex.: tiro instantâneo, mira laser, linha de visão.
 */
export function raycast(world: World, opts: Raycast2DOptions): RayHit2D | null {
  const len = Math.hypot(opts.dir.x, opts.dir.y);
  if (!len || opts.range <= 0) return null;
  const d = { x: opts.dir.x / len, y: opts.dir.y / len };
  const hits = resolveHits(world, opts.by, (overrides) => {
    let best: RayHit2D | null = null;
    for (const t of targets(world, opts, overrides)) {
      const h = rayShape(opts.from, d, t.shape);
      if (h && h.t <= opts.range && (!best || h.t < best.distance)) best = { entity: t.id, at: t.at, point: { x: opts.from.x + d.x * h.t, y: opts.from.y + d.y * h.t }, distance: h.t, normal: h.n };
    }
    const wall = rayTilemap(world, opts.from, d, best?.distance ?? opts.range);
    if (wall && (!best || wall.t < best.distance)) {
      const tr = world.entity(wall.id).read(Transform2D);
      best = { entity: wall.id, at: { x: tr.x, y: tr.y, z: 0 }, point: { x: opts.from.x + d.x * wall.t, y: opts.from.y + d.y * wall.t }, distance: wall.t, normal: wall.n };
    }
    return best ? [best] : [];
  }, opts.key);
  return hits[0] ?? null;
}

function closestPoint(p: V2, s: Shape): V2 {
  if (s.kind === 'circle') {
    const d = { x: p.x - s.c.x, y: p.y - s.c.y };
    const len = Math.hypot(d.x, d.y);
    return len <= s.r ? p : { x: s.c.x + (d.x / len) * s.r, y: s.c.y + (d.y / len) * s.r };
  }
  const l = rotate({ x: p.x - s.c.x, y: p.y - s.c.y }, -s.rot);
  let q: V2;
  if (s.kind === 'box') q = { x: Math.max(-s.hw, Math.min(s.hw, l.x)), y: Math.max(-s.hh, Math.min(s.hh, l.y)) };
  else {
    const a = { x: 0, y: Math.max(-s.half, Math.min(s.half, l.y)) };
    const d = { x: l.x - a.x, y: l.y - a.y };
    const len = Math.hypot(d.x, d.y);
    q = len <= s.r ? l : { x: a.x + (d.x / len) * s.r, y: a.y + (d.y / len) * s.r };
  }
  const w = rotate(q, s.rot);
  return { x: s.c.x + w.x, y: s.c.y + w.y };
}

/**
 * Colliders sólidos que encostam num círculo (ou num arco, com `dir` + `angle`), do mais
 * perto ao mais longe. Parede entre o centro e o alvo protege. Ex.: faca, soco, explosão.
 */
export function overlap(world: World, opts: Overlap2DOptions): OverlapHit2D[] {
  const dirLen = opts.dir ? Math.hypot(opts.dir.x, opts.dir.y) : 0;
  const cosHalf = opts.angle !== undefined && dirLen ? Math.cos(opts.angle) : -2;
  const inArc = (p: V2) => {
    if (cosHalf <= -1) return true;
    const v = { x: p.x - opts.at.x, y: p.y - opts.at.y };
    const len = Math.hypot(v.x, v.y);
    return len < 1e-9 || (v.x * opts.dir!.x + v.y * opts.dir!.y) / (len * dirLen) >= cosHalf;
  };
  return resolveHits(world, opts.by, (overrides) => {
    const out: OverlapHit2D[] = [];
    for (const t of targets(world, opts, overrides)) {
      const point = closestPoint(opts.at, t.shape);
      const distance = Math.hypot(point.x - opts.at.x, point.y - opts.at.y);
      // shortcut: o arco testa o ponto mais perto e o centro do alvo, não a forma inteira; serve para golpes curtos.
      if (distance > opts.radius || !(inArc(point) || inArc(t.shape.c))) continue;
      if (opts.walls !== false && distance > 0) {
        const wall = rayTilemap(world, opts.at, { x: (point.x - opts.at.x) / distance, y: (point.y - opts.at.y) / distance }, distance);
        if (wall && wall.t < distance - 1e-6) continue;
      }
      out.push({ entity: t.id, at: t.at, point, distance });
    }
    return out.sort((a, b) => a.distance - b.distance);
  }, opts.key);
}

/**
 * Onde a entidade aparece na tela deste cliente: posição + deslocamento visual (correção suave ou
 * interpolação de outro jogador). Para efeitos (faísca, som) saírem de onde o jogador está vendo.
 */
export function shownPosition(world: World, id: string): V2 | null {
  if (!world.exists(id) || !world.entity(id).has(Transform2D)) return null;
  const t = world.entity(id).read(Transform2D);
  const o = world.visualOffsets.get(id);
  return { x: t.x + (o?.x ?? 0), y: t.y + (o?.y ?? 0) };
}
