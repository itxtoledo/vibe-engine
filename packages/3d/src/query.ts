/**
 * Consultas instantâneas 3D: raio (tiro hitscan, laser, mira) e área (faca, soco,
 * explosão). Mesmo contrato do 2D (`raycast`/`overlap` em @vibe-engine/2d): leem o
 * ECS (Transform3D, Collider3D, BlockGrid), não o Rapier, e com `by: jogador` passam
 * pela lag compensation do multiplayer. Colliders `trigger` não contam.
 */
import { resolveHits, seenOffset, type EntityRef, type HitClaim, type Vec3, type World } from '@vibe-engine/core';
import { BlockGrid, Collider3D, Transform3D } from './components.ts';

interface Quat { x: number; y: number; z: number; w: number }

interface QueryBase {
  ignore?: string[];
  /** Só entidades com collider que passam aqui contam; as outras são atravessadas. BlockGrids sempre bloqueiam. */
  filter?: (e: EntityRef) => boolean;
  /** Jogador que fez a ação: no multiplayer, liga a lag compensation. */
  by?: string;
  /** Com `by`: nome estável da consulta (ex.: o id da bala, que varre o caminho a cada tick). Projéteis devem passar. */
  key?: string;
}

export interface Raycast3DOptions extends QueryBase { from: Vec3; dir: Vec3; /** m */ range: number }
export interface RayHit3D extends HitClaim { point: Vec3; distance: number; normal: Vec3 }
export interface Overlap3DOptions extends QueryBase {
  at: Vec3;
  radius: number;
  /** Cone (golpe): direção e meia-abertura em radianos. Sem isto, esfera inteira. */
  dir?: Vec3;
  angle?: number;
  /** Bloco entre o centro e o alvo protege (padrão true). */
  walls?: boolean;
}
export interface OverlapHit3D extends HitClaim { point: Vec3; distance: number }

type Shape =
  | { kind: 'sphere'; c: Vec3; r: number }
  | { kind: 'box'; c: Vec3; h: Vec3; q: Quat }
  | { kind: 'capsule'; c: Vec3; half: number; r: number; q: Quat };

const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const mul = (a: Vec3, s: number): Vec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
/** v rotacionado por q (unitário). */
function rot(v: Vec3, q: Quat): Vec3 {
  const tx = 2 * (q.y * v.z - q.z * v.y), ty = 2 * (q.z * v.x - q.x * v.z), tz = 2 * (q.x * v.y - q.y * v.x);
  return { x: v.x + q.w * tx + (q.y * tz - q.z * ty), y: v.y + q.w * ty + (q.z * tx - q.x * tz), z: v.z + q.w * tz + (q.x * ty - q.y * tx) };
}
const inv = (q: Quat): Quat => ({ x: -q.x, y: -q.y, z: -q.z, w: q.w });

function targets(world: World, q: QueryBase, overrides: ReadonlyMap<string, Vec3>) {
  const skip = new Set(q.ignore ?? []);
  const out: Array<{ id: string; at: Vec3; shape: Shape }> = [];
  for (const e of world.query(Transform3D, Collider3D)) {
    if (skip.has(e.id)) continue;
    const col = e.read(Collider3D);
    if (col.trigger || (q.filter && !q.filter(e))) continue;
    const tr = e.read(Transform3D);
    const at = overrides.get(e.id) ?? add(tr.position, seenOffset(world, q.by, e.id) ?? { x: 0, y: 0, z: 0 });
    const c = add(at, rot(col.offset, tr.rotation));
    const shape: Shape = col.shape === 'sphere' ? { kind: 'sphere', c, r: col.radius }
      : col.shape === 'capsule' ? { kind: 'capsule', c, half: Math.max(0, col.height / 2 - col.radius), r: col.radius, q: tr.rotation }
      : { kind: 'box', c, h: mul(col.size, 0.5), q: tr.rotation };
    out.push({ id: e.id, at: { ...at }, shape });
  }
  return out;
}

function raySphere(o: Vec3, d: Vec3, c: Vec3, r: number): { t: number; n: Vec3 } | null {
  const m = sub(o, c);
  const cc = dot(m, m) - r * r;
  if (cc <= 0) return { t: 0, n: mul(d, -1) };
  const b = dot(m, d);
  const disc = b * b - cc;
  if (b > 0 || disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  return { t, n: mul(sub(add(o, mul(d, t)), c), 1 / r) };
}

function rayAabb(o: Vec3, d: Vec3, h: Vec3): { t: number; n: Vec3 } | null {
  let tmin = -Infinity, tmax = Infinity;
  let n: Vec3 = { x: 0, y: 0, z: 0 };
  for (const axis of ['x', 'y', 'z'] as const) {
    if (Math.abs(d[axis]) < 1e-12) { if (Math.abs(o[axis]) > h[axis]) return null; continue; }
    let t1 = (-h[axis] - o[axis]) / d[axis], t2 = (h[axis] - o[axis]) / d[axis];
    const sign = t1 > t2 ? 1 : -1;
    if (t1 > t2) [t1, t2] = [t2, t1];
    if (t1 > tmin) { tmin = t1; n = { x: 0, y: 0, z: 0, [axis]: sign }; }
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  if (tmax < 0) return null;
  return tmin < 0 ? { t: 0, n: mul(d, -1) } : { t: tmin, n };
}

/** Cápsula vertical (eixo y local) centrada na origem: cilindro do meio ∪ esferas nas pontas. */
function rayCapsule(o: Vec3, d: Vec3, half: number, r: number): { t: number; n: Vec3 } | null {
  let best: { t: number; n: Vec3 } | null = null;
  const keep = (h: { t: number; n: Vec3 } | null) => { if (h && (!best || h.t < best.t)) best = h; };
  keep(raySphere(o, d, { x: 0, y: -half, z: 0 }, r));
  keep(raySphere(o, d, { x: 0, y: half, z: 0 }, r));
  // Cilindro infinito em y, cortado em |y| ≤ half.
  const a = d.x * d.x + d.z * d.z;
  const b = o.x * d.x + o.z * d.z;
  const c = o.x * o.x + o.z * o.z - r * r;
  if (c <= 0 && Math.abs(o.y) <= half) keep({ t: 0, n: mul(d, -1) });
  else if (a > 1e-12) {
    const disc = b * b - a * c;
    if (disc >= 0) {
      const t = (-b - Math.sqrt(disc)) / a;
      const y = o.y + d.y * t;
      if (t >= 0 && Math.abs(y) <= half) keep({ t, n: { x: (o.x + d.x * t) / r, y: 0, z: (o.z + d.z * t) / r } });
    }
  }
  return best;
}

function rayShape(o: Vec3, d: Vec3, s: Shape): { t: number; n: Vec3 } | null {
  if (s.kind === 'sphere') return raySphere(o, d, s.c, s.r);
  const qi = inv(s.q);
  const lo = rot(sub(o, s.c), qi);
  const ld = rot(d, qi);
  const hit = s.kind === 'box' ? rayAabb(lo, ld, s.h) : rayCapsule(lo, ld, s.half, s.r);
  return hit && { t: hit.t, n: rot(hit.n, s.q) };
}

/** Primeiro bloco sólido de uma BlockGrid no caminho (DDA 3D). */
function rayGrid(world: World, o: Vec3, d: Vec3, max: number): { t: number; n: Vec3; id: string } | null {
  let best: { t: number; n: Vec3; id: string } | null = null;
  for (const e of world.query(Transform3D, BlockGrid)) {
    const g = e.read(BlockGrid);
    const s = g.cellSize;
    const origin = e.read(Transform3D).position;
    const size = { x: g.width, y: g.height, z: g.depth };
    const p = mul(sub(o, origin), 1 / s);
    const v = mul(d, 1 / s);
    const box = rayAabb(sub(p, mul(size, 0.5)), v, mul(size, 0.5));
    if (!box || box.t > max) continue;
    let t = box.t;
    let n = box.n;
    const solid = (x: number, y: number, z: number) => {
      const i = g.cells[x + z * g.width + y * g.width * g.depth] ?? -1;
      return i >= 0 && (g.palette[i]?.collides ?? true);
    };
    const start = add(p, mul(v, t));
    const cell = { x: 0, y: 0, z: 0 }, step = { x: 0, y: 0, z: 0 }, delta = { x: 0, y: 0, z: 0 }, next = { x: 0, y: 0, z: 0 };
    for (const a of ['x', 'y', 'z'] as const) {
      cell[a] = Math.min(size[a] - 1, Math.max(0, Math.floor(start[a])));
      step[a] = Math.sign(v[a]);
      delta[a] = step[a] ? Math.abs(1 / v[a]) : Infinity;
      next[a] = step[a] ? t + (step[a] > 0 ? cell[a] + 1 - start[a] : start[a] - cell[a]) * delta[a] : Infinity;
    }
    const inside = () => cell.x >= 0 && cell.y >= 0 && cell.z >= 0 && cell.x < size.x && cell.y < size.y && cell.z < size.z;
    while (t <= max && inside()) {
      if (solid(cell.x, cell.y, cell.z)) { if (!best || t < best.t) best = { t, n, id: e.id }; break; }
      const a = next.x < next.y ? (next.x < next.z ? 'x' : 'z') : (next.y < next.z ? 'y' : 'z');
      t = next[a];
      next[a] += delta[a];
      cell[a] += step[a];
      n = { x: 0, y: 0, z: 0, [a]: -step[a] };
    }
  }
  return best;
}

/** Raio 3D: primeiro collider sólido ou bloco no caminho, ou null. */
export function raycast3D(world: World, opts: Raycast3DOptions): RayHit3D | null {
  const l = len(opts.dir);
  if (!l || opts.range <= 0) return null;
  const d = mul(opts.dir, 1 / l);
  const hits = resolveHits(world, opts.by, (overrides) => {
    let best: RayHit3D | null = null;
    for (const t of targets(world, opts, overrides)) {
      const h = rayShape(opts.from, d, t.shape);
      if (h && h.t <= opts.range && (!best || h.t < best.distance)) best = { entity: t.id, at: t.at, point: add(opts.from, mul(d, h.t)), distance: h.t, normal: h.n };
    }
    const wall = rayGrid(world, opts.from, d, best?.distance ?? opts.range);
    if (wall && (!best || wall.t < best.distance)) best = { entity: wall.id, at: { ...world.entity(wall.id).read(Transform3D).position }, point: add(opts.from, mul(d, wall.t)), distance: wall.t, normal: wall.n };
    return best ? [best] : [];
  }, opts.key);
  return hits[0] ?? null;
}

function closestPoint(p: Vec3, s: Shape): Vec3 {
  if (s.kind === 'sphere') {
    const v = sub(p, s.c);
    const l = len(v);
    return l <= s.r ? p : add(s.c, mul(v, s.r / l));
  }
  const l = rot(sub(p, s.c), inv(s.q));
  let q: Vec3;
  if (s.kind === 'box') q = { x: Math.max(-s.h.x, Math.min(s.h.x, l.x)), y: Math.max(-s.h.y, Math.min(s.h.y, l.y)), z: Math.max(-s.h.z, Math.min(s.h.z, l.z)) };
  else {
    const a = { x: 0, y: Math.max(-s.half, Math.min(s.half, l.y)), z: 0 };
    const v = sub(l, a);
    const vl = len(v);
    q = vl <= s.r ? l : add(a, mul(v, s.r / vl));
  }
  return add(s.c, rot(q, s.q));
}

/** Colliders sólidos que encostam numa esfera (ou num cone, com `dir` + `angle`), do mais perto ao mais longe. */
export function overlap3D(world: World, opts: Overlap3DOptions): OverlapHit3D[] {
  const dl = opts.dir ? len(opts.dir) : 0;
  const cosHalf = opts.angle !== undefined && dl ? Math.cos(opts.angle) : -2;
  const inCone = (p: Vec3) => {
    if (cosHalf <= -1) return true;
    const v = sub(p, opts.at);
    const l = len(v);
    return l < 1e-9 || dot(v, opts.dir!) / (l * dl) >= cosHalf;
  };
  return resolveHits(world, opts.by, (overrides) => {
    const out: OverlapHit3D[] = [];
    for (const t of targets(world, opts, overrides)) {
      const point = closestPoint(opts.at, t.shape);
      const distance = len(sub(point, opts.at));
      // shortcut: o cone testa o ponto mais perto e o centro do alvo, não a forma inteira; serve para golpes curtos.
      if (distance > opts.radius || !(inCone(point) || inCone(t.shape.c))) continue;
      if (opts.walls !== false && distance > 0) {
        const wall = rayGrid(world, opts.at, mul(sub(point, opts.at), 1 / distance), distance);
        if (wall && wall.t < distance - 1e-6) continue;
      }
      out.push({ entity: t.id, at: t.at, point, distance });
    }
    return out.sort((a, b) => a.distance - b.distance);
  }, opts.key);
}
