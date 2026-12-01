/**
 * Artefatos de execução (#39) e replay (#37), em `.vibe/runs/<runId>/` (fora do Git):
 *
 * - `run.json`: id, tipo, data, versão da engine, commit, cena, seed, frames, status, hash, arquivos;
 * - `events.ndjson`, `logs.ndjson` (console do jogo), `inputs.json` (formato de `world.input.recorded()`);
 * - `trace.json`: hash do estado em cada tick e o estado inteiro a cada `SNAPSHOT_EVERY` ticks e no fim;
 * - `assertions.json` (só `vibe test`).
 *
 * O replay roda a mesma cena, seed e inputs com o código de agora e aponta o
 * primeiro tick cujo hash difere, com as diferenças de componente.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { format } from 'node:util';
import type { InputChange, World } from '@vibe-engine/core';
import { CliError } from './registry.ts';

export const SNAPSHOT_EVERY = 60;
/** Runs guardados por projeto; os mais antigos saem. */
const KEEP_RUNS = 50;

export const runsDir = (root: string) => join(root, '.vibe', 'runs');

type Entities = Record<string, Record<string, unknown>>;

export interface RunMeta {
  schema: 'vibe.run/1';
  runId: string;
  kind: 'run' | 'session' | 'test' | 'screenshot' | 'net-bench';
  createdAt: string;
  engineVersion: string;
  git: { commit: string; dirty: boolean } | null;
  project: string;
  scene?: string;
  seed?: number;
  frames?: number;
  hash?: string;
  status: 'passed' | 'failed' | 'error';
  error?: { message: string; frame?: number; source?: string };
  /** Saves em arquivo podem ter mudado entre o run e o replay. */
  saveDir?: string;
  files: string[];
}

export interface Recorder {
  /** Chamado depois de cada `world.step(1)`. */
  afterStep(): void;
  readonly events: Array<{ frame: number; name: string; payload: unknown }>;
  readonly logs: Array<{ frame: number; level: string; message: string }>;
  readonly hashes: string[];
  readonly snapshots: Record<number, Entities>;
  /** Para de capturar o console. */
  stop(): void;
}

/** Grava hash por tick, eventos e o console do jogo a partir do estado atual do world. */
export function createRecorder(world: World): Recorder {
  const events: Recorder['events'] = [];
  const logs: Recorder['logs'] = [];
  const hashes: string[] = [];
  const snapshots: Record<number, Entities> = {};
  const start = world.frame;
  hashes[start] = world.hash();
  snapshots[start] = world.observe({}).entities;
  const levels = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const original = Object.fromEntries(levels.map((l) => [l, console[l]]));
  for (const level of levels) console[level] = (...args: unknown[]) => void logs.push({ frame: world.frame, level, message: format(...args) });
  return {
    afterStep() {
      const f = world.frame;
      for (const e of world.observe({ entityIds: [], sinceFrame: f - 1 }).events) if (e.frame === f - 1) events.push({ frame: e.frame, name: e.name, payload: e.payload });
      hashes[f] = world.hash();
      if (f % SNAPSHOT_EVERY === 0) snapshots[f] = world.observe({}).entities;
    },
    events,
    logs,
    hashes,
    snapshots,
    stop() {
      for (const level of levels) console[level] = original[level]!;
    },
  };
}

export function writeRun(root: string, meta: Omit<RunMeta, 'schema' | 'createdAt' | 'engineVersion' | 'git' | 'files'>, data: { recorder?: Recorder; world?: World; inputs?: InputChange[]; assertions?: unknown; blobs?: Record<string, Uint8Array> }): string {
  const dir = join(runsDir(root), meta.runId);
  mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  const put = (name: string, text: string) => {
    writeFileSync(join(dir, name), text);
    files.push(name);
  };
  const { recorder: rec, world } = data;
  if (rec) {
    if (world) rec.snapshots[world.frame] = world.observe({}).entities;
    put('events.ndjson', rec.events.map((e) => JSON.stringify(e)).join('\n'));
    put('logs.ndjson', rec.logs.map((l) => JSON.stringify(l)).join('\n'));
    put('trace.json', JSON.stringify({ hashes: Object.fromEntries(rec.hashes.map((h, f) => [f, h]).filter(([, h]) => h !== undefined)), snapshots: rec.snapshots }));
  }
  if (data.inputs) put('inputs.json', JSON.stringify(data.inputs, null, 2));
  if (data.assertions !== undefined) put('assertions.json', JSON.stringify(data.assertions, null, 2));
  for (const [name, bytes] of Object.entries(data.blobs ?? {})) {
    writeFileSync(join(dir, name), bytes);
    files.push(name);
  }
  const full: RunMeta = { schema: 'vibe.run/1', ...meta, createdAt: new Date().toISOString(), engineVersion: engineVersion(), git: gitInfo(root), files: ['run.json', ...files] };
  writeFileSync(join(dir, 'run.json'), JSON.stringify(full, null, 2));
  prune(root);
  return `.vibe/runs/${meta.runId}`;
}

export function listRuns(root: string): RunMeta[] {
  const dir = runsDir(root);
  if (!existsSync(dir)) return [];
  const out: RunMeta[] = [];
  for (const id of readdirSync(dir)) {
    try {
      out.push(JSON.parse(readFileSync(join(dir, id, 'run.json'), 'utf8')));
    } catch { /* run pela metade: ignora */ }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function readRun(root: string, id: string) {
  const dir = join(runsDir(root), id);
  if (!existsSync(join(dir, 'run.json'))) {
    const ids = listRuns(root).slice(0, 10).map((r) => r.runId);
    throw new CliError('run-not-found', `run '${id}' is not in .vibe/runs`, { detail: { recent: ids }, hint: ids.length ? `recent: ${ids.join(', ')} (vibe runs)` : 'vibe run or vibe session save create runs' });
  }
  const meta = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')) as RunMeta;
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : null);
  const trace = read('trace.json');
  const events = read('events.ndjson');
  return {
    meta,
    inputs: JSON.parse(read('inputs.json') ?? '[]') as InputChange[],
    trace: trace ? (JSON.parse(trace) as { hashes: Record<string, string>; snapshots: Record<string, Entities> }) : null,
    events: events ? events.split('\n').filter(Boolean).map((l) => JSON.parse(l) as { frame: number; name: string; payload: unknown }) : [],
  };
}

export interface FieldDiff {
  entity: string;
  component?: string;
  path: string;
  recorded: unknown;
  now: unknown;
}

/** Diferenças entre dois estados (entidade a mais/a menos, componente a mais/a menos, campo a campo). */
export function diffEntities(recorded: Entities, now: Entities, limit = 50): FieldDiff[] {
  const out: FieldDiff[] = [];
  const add = (d: FieldDiff) => out.length < limit && out.push(d);
  for (const id of new Set([...Object.keys(recorded), ...Object.keys(now)])) {
    const a = recorded[id];
    const b = now[id];
    if (!a || !b) { add({ entity: id, path: '', recorded: a ? 'exists' : 'missing', now: b ? 'exists' : 'missing' }); continue; }
    for (const c of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[c], b[c], c, id, c, add);
  }
  return out;
}

function walk(a: unknown, b: unknown, path: string, entity: string, component: string, add: (d: FieldDiff) => void) {
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) walk((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`, entity, component, add);
    return;
  }
  if (!Object.is(a, b)) add({ entity, component, path, recorded: a, now: b });
}

function prune(root: string) {
  const runs = listRuns(root);
  for (const r of runs.slice(KEEP_RUNS)) rmSync(join(runsDir(root), r.runId), { recursive: true, force: true });
}

function gitInfo(root: string): RunMeta['git'] {
  try {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const dirty = execFileSync('git', ['status', '--porcelain', '--', '.'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() !== '';
    return { commit, dirty };
  } catch {
    return null;
  }
}

let version: string | undefined;
function engineVersion(): string {
  if (version) return version;
  try {
    version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version as string;
  } catch {
    version = 'unknown';
  }
  return version;
}
