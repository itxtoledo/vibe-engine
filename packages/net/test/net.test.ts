/** Multiplayer headless (#46): 1 servidor + 2 clientes em rede emulada, sem browser. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World, createEventFeed, defineComponent, defineEvent, defineInput, defineListener, defineScene, defineSystem, t } from '@vibe-engine/core';
import { NetPlayerJoined, NetPlayerLeft, createClock, createLoopback, createNetClient, createNetServer, type LinkConditions, type NetClient, type NetClientOptions } from '@vibe-engine/net';

const controls = defineInput({ move: { type: 'axis' }, fire: { type: 'button' } });
const Shot = defineEvent<{ owner: string; n: number }>('arena.shot');
const Avatar = defineComponent('NetAvatar', { owner: t.string(), x: t.number(), shots: t.int(), score: t.int() });

const arena = defineScene({
  systems: [
    defineSystem('arena.move', {
      query: [Avatar],
      update({ entities, inputOf, emit }) {
        for (const e of entities) {
          const a = e.write(Avatar);
          const input = inputOf(a.owner);
          a.x += input.axis('move') * 3;
          if (input.pressed('fire')) { a.shots++; emit(Shot, { owner: a.owner, n: a.shots }); }
        }
      },
    }),
  ],
  listeners: [
    defineListener('arena.players', (on) => {
      on(NetPlayerJoined, ({ player }, { world }) => world.spawn(`avatar-${player}`, [Avatar({ owner: player })]));
      on(NetPlayerLeft, ({ player }, { world }) => world.despawn(`avatar-${player}`));
    }),
  ],
  setup() {},
});

const newWorld = async () => {
  const w = new World({ seed: 3, input: controls, scenes: { arena } });
  await w.start('arena');
  return w;
};

interface Peer { world: World; client: NetClient; net: ReturnType<typeof createLoopback> }

async function room(conditions: LinkConditions = { latencyMs: 50, jitterMs: 10 }) {
  const clock = createClock();
  const serverWorld = await newWorld();
  const server = createNetServer(serverWorld, { version: '1.0.0' });
  const hashes = new Map<number, string>();
  const clients: Peer[] = [];
  async function join(version: string | NetClientOptions = '1.0.0', seed: number = clients.length + 1): Promise<Peer> {
    const net = createLoopback(clock, { ...conditions, seed });
    server.connect(net.server);
    const world = await newWorld();
    const client = createNetClient(world, net.client, typeof version === 'string' ? { version } : { version: '1.0.0', ...version });
    const c = { world, client, net };
    clients.push(c);
    return c;
  }
  function run(ticks: number) {
    for (let i = 0; i < ticks; i++) {
      clock.advance(1000 / 60);
      server.tick();
      hashes.set(serverWorld.frame, serverWorld.hash());
      for (const c of clients) c.client.tick();
    }
  }
  return { clock, server, serverWorld, hashes, join, run, clients };
}

const x = (w: World, id: string) => w.entity(id).read(Avatar).x;

test('two clients at 100 ms RTT: both join, get an id and see each other', async () => {
  const r = await room();
  const a = await r.join();
  const b = await r.join();
  r.run(30);
  assert.deepEqual(r.server.players, ['p1', 'p2']);
  assert.equal(a.client.player, 'p1');
  assert.equal(b.client.player, 'p2');
  assert.ok(a.client.ready && b.client.ready);
  for (const c of [a, b]) assert.ok(c.world.exists('avatar-p1') && c.world.exists('avatar-p2'), `${c.client.player} sees both avatars`);
});

test('prediction: my input moves me on the same tick, without waiting ~6 ticks for the server', async () => {
  const r = await room();
  const a = await r.join();
  r.run(30);
  const before = x(a.world, 'avatar-p1');
  a.client.input.set('move', 1);
  r.run(1);
  assert.ok(x(a.world, 'avatar-p1') > before, 'moved locally right away');
  assert.equal(x(r.serverWorld, 'avatar-p1'), before, 'the server has not seen it yet');
});

test('the server confirms; the other client sees it; everyone converges to the server state', async () => {
  const r = await room();
  const a = await r.join();
  const b = await r.join();
  r.run(30);
  a.client.input.set('move', 1);
  r.run(20);
  a.client.input.press('fire');
  r.run(20);
  a.client.input.set('move', 0);
  r.run(60); // inputs param, rede assenta
  assert.ok(x(r.serverWorld, 'avatar-p1') > 0);
  assert.equal(r.serverWorld.entity('avatar-p1').read(Avatar).shots, 1, 'the press was not lost on the way');
  for (const c of [a, b]) {
    const frame = c.world.frame;
    const hash = c.world.hash();
    r.run(20); // o servidor alcança o tick em que o cliente estava
    assert.equal(hash, r.hashes.get(frame), `${c.client.player} at tick ${frame} matches the server`);
  }
  assert.ok(a.client.stats.skipped > 0, 'snapshots the prediction got right are not re-simulated');
  assert.ok(a.client.stats.lead >= 2);
});

test('authority: a client that edits its own state is corrected by the next snapshot', async () => {
  const r = await room();
  const a = await r.join();
  r.run(30);
  a.world.entity('avatar-p1').write(Avatar).score = 999; // trapaça local
  r.run(10);
  assert.equal(r.serverWorld.entity('avatar-p1').read(Avatar).score, 0);
  assert.equal(a.world.entity('avatar-p1').read(Avatar).score, 0, 'snapshot wins');
});

test('version mismatch is refused with an actionable message; leaving despawns the player', async () => {
  const r = await room();
  const a = await r.join();
  const old = await r.join('0.9.0');
  r.run(20);
  assert.equal(old.client.rejected?.code, 'version-mismatch');
  assert.match(old.client.rejected!.message, /reload/);
  assert.deepEqual(r.server.players, ['p1']);
  a.net.client.close();
  r.run(5);
  assert.equal(r.serverWorld.exists('avatar-p1'), true, 'dropped: waits to come back');
  assert.deepEqual(r.server.away, ['p1']);
  r.run(600);
  assert.equal(r.serverWorld.exists('avatar-p1'), false, 'gone after the grace period');
});

test('release: the seat of a player who dropped is freed on demand, and a newcomer takes it', async () => {
  const r = await room();
  const a = await r.join();
  r.run(20);
  const token = a.client.token;
  a.net.client.close();
  r.run(5);
  assert.deepEqual(r.server.away, ['p1']);
  assert.equal(r.server.release('p2'), false, 'only someone in the grace period can be released');
  assert.equal(r.server.release('p1'), true);
  assert.deepEqual(r.server.players, [], 'seat free at once, without waiting for the grace period');
  r.run(2);
  assert.equal(r.serverWorld.exists('avatar-p1'), false, 'NetPlayerLeft ran');
  const b = await r.join();
  r.run(20);
  assert.equal(b.client.player, 'p2', 'the newcomer is a new player');
  const back = await r.join({ token });
  r.run(20);
  assert.equal(back.client.player, null, 'the released player cannot come back with the old token');
  assert.deepEqual(r.server.players, ['p2'], 'and the seat stays with the newcomer');
});

test('bandwidth and stats are observable (for agents and the network debug view)', async () => {
  const r = await room();
  const a = await r.join();
  r.run(60);
  assert.ok(a.net.stats.messages > 60 && a.net.stats.bytes > 0);
  assert.ok(r.server.stats.snapshots >= 19);
});

test('regression: releasing or tapping a key on a tick where a snapshot arrives is not lost (no stuck fire, no missed jump)', async () => {
  // Antes, a reconciliação trocava o input ao vivo pelo último enviado: soltar o tiro nesse tick deixava atirando pra sempre.
  for (let offset = 0; offset < 6; offset++) {
    const r = await room({ latencyMs: 50 });
    const a = await r.join();
    r.run(30 + offset);
    a.client.input.set('move', 1);
    r.run(10);
    a.client.input.set('move', 0); // soltar
    r.run(60);
    const x1 = x(r.serverWorld, 'avatar-p1');
    r.run(30);
    assert.equal(x(r.serverWorld, 'avatar-p1'), x1, `offset ${offset}: stopped moving after release`);
    for (let i = 0; i < 6; i++) { a.client.input.press('fire'); r.run(1 + (i % 3)); r.run(7); } // toques rápidos em ticks variados
    r.run(30);
    assert.equal(r.serverWorld.entity('avatar-p1').read(Avatar).shots, 6, `offset ${offset}: every tap reached the server`);
  }
});

test('regression: an action held for the first time is not replayed into earlier ticks (no early jump, no stuck/teleport loop)', async () => {
  // Antes, o histórico só tinha as ações já usadas: ao re-simular, o botão segurado agora vazava para ticks antigos.
  const r = await room({ latencyMs: 40, jitterMs: 10 });
  const a = await r.join();
  r.run(40);
  a.client.input.set('move', 1); // primeira vez que 'move' aparece
  const predicted = new Map<number, string>();
  for (let i = 0; i < 12; i++) { r.run(1); predicted.set(a.world.frame, a.world.hash()); }
  r.run(30); // o servidor alcança todos esses ticks
  for (const [frame, hash] of predicted) assert.equal(hash, r.hashes.get(frame), `tick ${frame}: the client prediction disagrees with the server`);
});

test('effects: a remote player\'s shot reaches the other client\'s sound/particle feed once; my predicted shot is not played twice', async () => {
  const r = await room({ latencyMs: 50, jitterMs: 10 });
  const a = await r.join();
  const b = await r.join();
  const feeds = { a: createEventFeed(), b: createEventFeed() };
  const heard = { a: [] as string[], b: [] as string[] };
  const listen = () => { for (const k of ['a', 'b'] as const) for (const e of feeds[k]((k === 'a' ? a : b).world)) if (e.name === 'arena.shot') heard[k].push(JSON.stringify(e.payload)); };
  for (let i = 0; i < 30; i++) { r.run(1); listen(); }
  for (let shot = 0; shot < 3; shot++) { a.client.input.press('fire'); for (let i = 0; i < 20; i++) { r.run(1); listen(); } }
  for (let i = 0; i < 40; i++) { r.run(1); listen(); }
  const expected = [1, 2, 3].map((n) => JSON.stringify({ owner: 'p1', n }));
  assert.deepEqual(heard.a, expected, 'shooter: predicted shots once each');
  assert.deepEqual(heard.b, expected, 'the other player hears every remote shot once (they only exist in past frames after a snapshot)');
});

test('loopback loss: reliable resends the lost message late and holds the ones behind it (TCP); datagrams (reliable: false) are dropped (UDP)', async () => {
  const run = (mode: 'reliable' | 'unreliable') => {
    const clock = createClock();
    const net = createLoopback(clock, { latencyMs: 50, lossPercent: 30, mode, seed: 3 });
    for (let i = 0; i < 20; i++) net.client.send(i, { reliable: mode === 'reliable' });
    const arrivals: Array<{ at: number; v: number }> = [];
    for (let t = 0; t <= 2000; t += 10) { clock.advance(10); for (const v of net.server.receive()) arrivals.push({ at: clock.now, v: v as number }); }
    return { arrivals, lost: net.stats.lost };
  };
  const tcp = run('reliable');
  assert.ok(tcp.lost > 0);
  assert.deepEqual(tcp.arrivals.map((a) => a.v), [...Array(20).keys()], 'everything arrives, in order');
  assert.ok(tcp.arrivals.at(-1)!.at >= 50 + 100 + 200, 'a lost message comes after a resend (~RTT + 200 ms) and holds the rest');
  const udp = run('unreliable');
  assert.equal(udp.arrivals.length, 20 - udp.lost, 'lost messages never arrive');
  assert.ok(udp.arrivals.every((a) => a.at <= 70), 'the rest arrive on time');
});

test('prediction: skipWhenMatching re-simulates only when the prediction was wrong; off, every snapshot rolls back (same final state)', async () => {
  const play = async (skip: boolean) => {
    const r = await room();
    const a = await r.join({ prediction: { skipWhenMatching: skip } });
    await r.join();
    r.run(30);
    a.client.input.set('move', 1);
    r.run(40);
    a.client.input.set('move', 0);
    r.run(60);
    return { stats: a.client.stats, x: x(a.world, 'avatar-p1') };
  };
  const on = await play(true);
  const off = await play(false);
  assert.equal(off.stats.skipped, 0);
  assert.ok(on.stats.skipped > on.stats.snapshots / 2, `most snapshots matched (${on.stats.skipped} of ${on.stats.snapshots})`);
  assert.ok(on.stats.resimTicks < off.stats.resimTicks / 3, `re-simulated ${on.stats.resimTicks} vs ${off.stats.resimTicks} ticks`);
  assert.ok(Math.abs(on.x - off.x) < 0.01, 'same result');
});

test('datagrams: with 30% of inputs and snapshots lost, presses still arrive (input redundancy) and the client still converges', async () => {
  for (const [redundancy, expected] of [[3, 5], [0, -1]] as const) {
    const r = await room({ latencyMs: 40, jitterMs: 5, lossPercent: 30, mode: 'unreliable' });
    const a = await r.join({ inputRedundancy: redundancy });
    r.run(60);
    for (let i = 0; i < 5; i++) { a.client.input.press('fire'); r.run(20); }
    r.run(60);
    const shots = r.serverWorld.entity('avatar-p1').read(Avatar).shots;
    if (expected > 0) {
      assert.equal(shots, expected, 'every press reached the server');
      assert.equal(a.world.entity('avatar-p1').read(Avatar).shots, expected, 'and the client agrees');
    } else assert.ok(shots < 5, `without redundancy some presses are lost (${shots} of 5)`);
  }
});
