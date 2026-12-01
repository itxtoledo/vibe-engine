/**
 * `vibe net bench`: bancada de rede headless. Um servidor e N clientes do próprio
 * projeto numa rede emulada (latência, jitter, perda, modo TCP ou UDP), num
 * relógio virtual, com input aleatório (seed) nas ações do `defineInput`.
 * Mede o que o jogador sente: saltos e trancos na tela, correções, atraso da
 * interpolação, re-simulação, CPU e banda. Mesma seed = mesma partida.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { componentById, createRandom, netSettings, type InputValue, type World } from '@vibe-engine/core';
import { CliError, defineCommand } from './registry.ts';
import { CONFIG_FILE, PROJECT_ERRORS, createWorld, loadProject, type Project } from './project.ts';
import { writeRun } from './artifacts.ts';

interface Motion { maxStep: number; p99Step: number; maxJerk: number; p99Jerk: number; teleports: number }

export interface NetBenchOutput {
  runId: string;
  scene: string;
  unit: 'px' | 'm';
  conditions: { clients: number; latencyMs: number; jitterMs: number; lossPercent: number; mode: string; seconds: number; seed: number; snapshotEvery: number };
  /** Entidades dos outros jogadores (`NetOwner` de outro), como cada cliente as desenha. */
  remote: Motion;
  /** As suas entidades (previstas): tranco aqui é correção do servidor. */
  own: Motion;
  corrections: number;
  ownCorrections: number;
  interpDelayMs: { mean: number; max: number };
  resimTicksPerSnapshot: number;
  stalls: number;
  rttMs: number;
  clientTickMs: { p50: number; p95: number; max: number };
  serverTickMs: { p50: number; p95: number; max: number };
  bytesPerSecond: { down: number; up: number };
  lost: number;
  artifacts: string;
}

export const netBench = defineCommand<NetBenchOutput>({
  name: 'net bench',
  summary: 'Measure multiplayer smoothness headless: 1 server + N clients of this project on an emulated network (latency, jitter, loss), random input, virtual clock',
  flags: {
    clients: { type: 'number', default: 2, doc: 'clients (players)' },
    latency: { type: 'number', default: 50, doc: 'one-way latency in ms (RTT = 2×)' },
    jitter: { type: 'number', default: 10, doc: 'extra 0..jitter ms per message' },
    loss: { type: 'number', default: 0, doc: 'percent of messages lost each way' },
    mode: { type: 'string', default: 'reliable', doc: "'reliable' (WebSocket/TCP: a lost message is resent and holds the ones behind it) or 'unreliable' (UDP: it is dropped)" },
    seconds: { type: 'number', default: 20, doc: 'simulated seconds (the first 2 s are warm-up, not measured)' },
    scene: { type: 'string', doc: 'scene the server runs (default: the first *.room.ts scene, else startScene)' },
    seed: { type: 'number', default: 1, doc: 'seed of the network and of the random input' },
    'snapshot-every': { type: 'number', doc: 'override net.snapshotRate/snapshotEvery (ticks between snapshots)' },
    'interpolation-ticks': { type: 'number', doc: 'override the client interpolation delay in ticks (0 = off)' },
  },
  output: {
    runId: 'run id (.vibe/runs/<runId>/bench.json)',
    scene: 'scene', unit: "'px' (2D) or 'm' (3D)", conditions: 'what was emulated',
    remote: "other players' entities as drawn: maxStep/p99Step (distance per tick), maxJerk/p99Jerk (change of that step: a correction or a hitch shows here), teleports (steps above the smoothing limit, e.g. respawn)",
    own: 'your own predicted entities: same fields (jerk = server corrections)',
    corrections: 'visual corrections applied (all clients)', ownCorrections: 'of them, on the client\'s own entities',
    interpDelayMs: 'how far in the past others are drawn: mean and max', resimTicksPerSnapshot: 'ticks re-simulated per snapshot (prediction cost)',
    stalls: 'gaps above 150 ms between snapshots', rttMs: 'mean round trip', clientTickMs: 'wall time of one client tick (p50, p95, max)',
    serverTickMs: 'wall time of one server tick', bytesPerSecond: 'per player: down (server→client) and up', lost: 'messages lost', artifacts: 'run folder',
  },
  errors: { ...PROJECT_ERRORS, 'net-not-configured': 'vibe.config.ts has no net, or @vibe-engine/net is not installed', 'scene-not-found': 'the scene does not exist' },

  async run({ flags, io }) {
    const num = (n: string, min: number) => {
      const v = flags[n] as number;
      if (!Number.isFinite(v) || v < min) throw new CliError('usage', `--${n} must be a number >= ${min}, got ${v}`);
      return v;
    };
    const clients = num('clients', 1), latency = num('latency', 0), jitter = num('jitter', 0), loss = num('loss', 0), seconds = num('seconds', 3), seed = num('seed', 0);
    if (loss > 100) throw new CliError('usage', '--loss is a percent (0-100)');
    const mode = String(flags.mode);
    if (mode !== 'reliable' && mode !== 'unreliable') throw new CliError('usage', `--mode must be reliable or unreliable, got ${mode}`);

    const project = await loadProject(io.cwd);
    const net = project.config.net;
    if (!net) throw new CliError('net-not-configured', 'this project is single-player (no net in vibe.config.ts)', { source: CONFIG_FILE });
    let netPkg: typeof import('@vibe-engine/net');
    try {
      netPkg = await import(pathToFileURL(createRequire(join(io.cwd, CONFIG_FILE)).resolve('@vibe-engine/net')).href);
    } catch {
      throw new CliError('net-not-configured', '@vibe-engine/net is not installed in this project', { hint: 'add @vibe-engine/net to package.json' });
    }
    const room = project.rooms[0]?.def as ({ id: string; scene: string; resolveRules?: (v: Record<string, unknown>) => Record<string, unknown> } | undefined);
    const scene = (flags.scene as string | undefined) ?? room?.scene ?? project.config.startScene ?? project.scenes[0]?.id;
    if (!scene || !project.scenes.some((s) => s.id === scene)) throw new CliError('scene-not-found', `scene '${scene}' does not exist`, { detail: { scenes: project.scenes.map((s) => s.id) } });
    const params = room ? { room: { id: 'bench', type: room.id, name: 'bench' }, rules: room.resolveRules?.({}) ?? {} } : undefined;
    const settings = netSettings(project.config);
    const snapshotEvery = (flags['snapshot-every'] as number | undefined) ?? settings.server.snapshotEvery ?? 3;

    const open = async () => { const w = await createWorld(project as Project, 1); await w.start(scene, params); return w; };
    const clock = netPkg.createClock();
    const serverWorld = await open();
    const server = netPkg.createNetServer(serverWorld, { ...settings.server, snapshotEvery });
    const peers: Array<{ world: World; client: ReturnType<typeof netPkg.createNetClient>; link: ReturnType<typeof netPkg.createLoopback>; rng: ReturnType<typeof createRandom>; next: number }> = [];
    for (let i = 0; i < clients; i++) {
      const link = netPkg.createLoopback(clock, { latencyMs: latency, jitterMs: jitter, lossPercent: loss, mode, seed: seed * 1000 + i + 1 });
      server.connect(link.server);
      const world = await open();
      const interp = flags['interpolation-ticks'] as number | undefined;
      const client = netPkg.createNetClient(world, link.client, { ...settings.client, now: () => clock.now, ...(interp !== undefined ? { interpolationTicks: interp } : {}) });
      peers.push({ world, client, link, rng: createRandom(seed * 7919 + i), next: 0 });
    }

    const actions = Object.entries(serverWorld.inputMap?.actions ?? {}).filter(([, s]) => !s.local);
    const randomInput = (rng: ReturnType<typeof createRandom>, type: string): InputValue => {
      if (type === 'button') return rng.float() < 0.3;
      if (type === 'vector2') { if (rng.float() < 0.2) return [0, 0]; const a = rng.float() * Math.PI * 2; return [Math.cos(a), Math.sin(a)]; }
      return [-1, 0, 1][Math.floor(rng.float() * 3)]!;
    };

    const dt = 1000 / serverWorld.tickRate;
    const total = Math.round(seconds * serverWorld.tickRate);
    const warm = Math.min(total - 1, 2 * serverWorld.tickRate);
    const unit: 'px' | 'm' = project.config.dimension === '3d' ? 'm' : 'px';
    const teleport = unit === 'm' ? 2 : 48;
    const tracks = { remote: newTrack(), own: newTrack() };
    const last = peers.map(() => new Map<string, { x: number; y: number; z: number; vx: number; vy: number; vz: number; seen: boolean }>());
    const clientMs: number[] = [], serverMs: number[] = [], delays: number[] = [];
    const Owner = () => componentById('NetOwner');

    for (let t = 0; t < total; t++) {
      clock.advance(dt);
      let t0 = performance.now();
      server.tick();
      if (t >= warm) serverMs.push(performance.now() - t0);
      for (const [i, p] of peers.entries()) {
        if (t >= p.next && p.client.ready) {
          for (const [action, spec] of actions) p.client.input.set(action, randomInput(p.rng, spec.type));
          p.next = t + 20 + Math.floor(p.rng.float() * 40);
        }
        t0 = performance.now();
        p.client.tick();
        if (t < warm || !p.client.ready) continue;
        clientMs.push(performance.now() - t0);
        delays.push(p.client.stats.interpDelay * dt);
        measure(p.world, p.client.player, Owner(), last[i]!, tracks, teleport);
      }
    }

    const sum = (f: (p: typeof peers[0]) => number) => peers.reduce((n, p) => n + f(p), 0);
    const runId = `r_${randomUUID().slice(0, 8)}`;
    const out: Omit<NetBenchOutput, 'artifacts'> = {
      runId, scene, unit,
      conditions: { clients, latencyMs: latency, jitterMs: jitter, lossPercent: loss, mode, seconds, seed, snapshotEvery },
      remote: summary(tracks.remote), own: summary(tracks.own),
      corrections: sum((p) => p.client.stats.corrections), ownCorrections: sum((p) => p.client.stats.ownCorrections),
      interpDelayMs: { mean: round(delays.reduce((a, b) => a + b, 0) / Math.max(1, delays.length)), max: round(Math.max(0, ...delays)) },
      resimTicksPerSnapshot: round(sum((p) => p.client.stats.resimTicks) / Math.max(1, sum((p) => p.client.stats.snapshots))),
      stalls: sum((p) => p.client.stats.stalls), rttMs: round(sum((p) => p.client.stats.rtt) / clients),
      clientTickMs: percentiles(clientMs), serverTickMs: percentiles(serverMs),
      bytesPerSecond: { down: Math.round(sum((p) => p.link.stats.down) / clients / seconds), up: Math.round(sum((p) => p.link.stats.up) / clients / seconds) },
      lost: sum((p) => p.link.stats.lost),
    };
    const artifacts = writeRun(io.cwd, { runId, kind: 'net-bench', project: project.config.name ?? '', scene, seed, status: 'passed' }, { blobs: { 'bench.json': Buffer.from(JSON.stringify(out, null, 2)) } });
    return { ...out, artifacts };
  },

  human: (o) => [
    `${o.scene} · ${o.conditions.clients} clients · ${o.conditions.latencyMs}±${o.conditions.jitterMs} ms one-way · loss ${o.conditions.lossPercent}% (${o.conditions.mode}) · snapshot every ${o.conditions.snapshotEvery} ticks · ${o.conditions.seconds} s`,
    `others on screen: max step ${o.remote.maxStep} ${o.unit} · max jerk ${o.remote.maxJerk} (p99 ${o.remote.p99Jerk}) · teleports ${o.remote.teleports}`,
    `own (predicted): max jerk ${o.own.maxJerk} (p99 ${o.own.p99Jerk}) · corrections ${o.corrections} (own ${o.ownCorrections})`,
    `drawn in the past: ${o.interpDelayMs.mean} ms mean, ${o.interpDelayMs.max} max · stalls ${o.stalls} · rtt ${o.rttMs} ms · lost ${o.lost}`,
    `prediction: ${o.resimTicksPerSnapshot} ticks re-simulated per snapshot · client tick p95 ${o.clientTickMs.p95} ms · server tick p95 ${o.serverTickMs.p95} ms`,
    `bandwidth per player: ${(o.bytesPerSecond.down / 1024).toFixed(1)} KB/s down, ${(o.bytesPerSecond.up / 1024).toFixed(1)} KB/s up · ${o.artifacts}`,
  ].join('\n'),
});

type Track = { steps: number[]; jerks: number[]; teleports: number };
const newTrack = (): Track => ({ steps: [], jerks: [], teleports: 0 });

/** Passo e tranco de cada entidade desenhada (posição + deslocamento visual), separando as dos outros e as suas. */
function measure(world: World, me: string | null, owner: ReturnType<typeof componentById>, prev: Map<string, { x: number; y: number; z: number; vx: number; vy: number; vz: number; seen: boolean }>, tracks: { remote: Track; own: Track }, teleport: number) {
  if (!owner) return;
  const T2 = componentById('Transform2D'), T3 = componentById('Transform3D');
  const alive = new Set<string>();
  for (const e of world.query(owner)) {
    if (world.visualHidden.has(e.id)) { prev.delete(e.id); continue; }
    let p: { x: number; y: number; z: number } | null = null;
    if (T2 && e.has(T2)) { const t = e.read(T2) as { x: number; y: number }; p = { x: t.x, y: t.y, z: 0 }; }
    else if (T3 && e.has(T3)) p = { ...(e.read(T3) as { position: { x: number; y: number; z: number } }).position };
    if (!p) continue;
    const o = world.visualOffsets.get(e.id);
    if (o) { p.x += o.x; p.y += o.y; p.z += o.z; }
    alive.add(e.id);
    const track = (e.read(owner) as { player: string }).player === me ? tracks.own : tracks.remote;
    const was = prev.get(e.id);
    const v = was ? { x: p.x - was.x, y: p.y - was.y, z: p.z - was.z } : { x: 0, y: 0, z: 0 };
    const step = Math.hypot(v.x, v.y, v.z);
    if (was && step > teleport) track.teleports++;
    else if (was) {
      track.steps.push(step);
      if (was.seen) track.jerks.push(Math.hypot(v.x - was.vx, v.y - was.vy, v.z - was.vz));
    }
    prev.set(e.id, { ...p, vx: v.x, vy: v.y, vz: v.z, seen: !!was && step <= teleport });
  }
  for (const id of prev.keys()) if (!alive.has(id)) prev.delete(id);
}

function summary(t: Track): Motion {
  const at = (xs: number[], q: number) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return round(s[Math.min(s.length - 1, Math.floor(q * s.length))]!); };
  return { maxStep: at(t.steps, 1), p99Step: at(t.steps, 0.99), maxJerk: at(t.jerks, 1), p99Jerk: at(t.jerks, 0.99), teleports: t.teleports };
}

const round = (n: number) => Math.round(n * 100) / 100;

function percentiles(ms: number[]) {
  if (!ms.length) return { p50: 0, p95: 0, max: 0 };
  const s = [...ms].sort((a, b) => a - b);
  const at = (q: number) => round(s[Math.min(s.length - 1, Math.floor(q * s.length))]!);
  return { p50: at(0.5), p95: at(0.95), max: at(1) };
}
