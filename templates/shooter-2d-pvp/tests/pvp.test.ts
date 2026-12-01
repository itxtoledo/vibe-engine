/** Testes headless do PvP: 1 servidor + 2 clientes em rede emulada (100 ms de RTT), sem browser. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createWorld, loadProject, openScene } from '@vibe-engine/cli';
import { UiButton, UiInput, UiText, memorySaveStore, type World } from '@vibe-engine/core';
import { Label2D, Transform2D, RigidBody2D } from '@vibe-engine/2d';
import { NetJoinRoom, NetJoined, NetPlayerJoined, createRoomClient, createRoomHub, createClock, createLoopback, createNetClient, createNetServer, type NetClient } from '@vibe-engine/net';
import { Fighter } from '../src/components/fighter.component.ts';
import { Arena, Gun, Tracer } from '../src/components/gun.component.ts';
import ArenaRoom from '../src/rooms/arena.room.ts';
import { PlayerSave } from '../src/saves/player.save.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

async function match() {
  const clock = createClock();
  const sw = await openScene(root, { scene: 'arena' });
  const server = createNetServer(sw);
  const clients: Array<{ world: World; client: NetClient }> = [];
  const links: Array<ReturnType<typeof createLoopback>> = [];
  for (const seed of [1, 2]) {
    const net = createLoopback(clock, { latencyMs: 50, jitterMs: 8, seed });
    links.push(net);
    server.connect(net.server);
    const world = await openScene(root, { scene: 'arena' });
    clients.push({ world, client: createNetClient(world, net.client) });
  }
  const run = (ticks: number) => { for (let i = 0; i < ticks; i++) { clock.advance(1000 / 60); server.tick(); for (const c of clients) c.client.tick(); } };
  return { sw, server, clients, run, links, a: clients[0]!, b: clients[1]! };
}

const fighter = (w: World, p: string) => w.entity(`fighter-${p}`).read(Fighter);

test('two players join: different spawn points and colors; each client follows its own fighter', async () => {
  const m = await match();
  m.run(60);
  const p1 = m.sw.entity('fighter-p1').read(Transform2D);
  const p2 = m.sw.entity('fighter-p2').read(Transform2D);
  assert.notDeepEqual([p1.x, p1.y], [p2.x, p2.y]);
  assert.equal(fighter(m.sw, 'p1').color, 'green');
  assert.equal(fighter(m.sw, 'p2').color, 'blue');
  assert.equal((m.a.world.observe({ entityIds: ['camera'] }).entities.camera!.Camera2D as { follow: string }).follow, 'fighter-p1');
  assert.equal((m.b.world.observe({ entityIds: ['camera'] }).entities.camera!.Camera2D as { follow: string }).follow, 'fighter-p2');
  assert.match((m.b.world.observe({ entityIds: ['hud/hp'] }).entities['hud/hp']!.UiText as { text: string }).text, /■■■■■  pistola/);
});

test('shooting: p1 hits p2 on the server (damage, knockback), kills it, scores, and p2 respawns with a shield', async () => {
  const m = await match();
  m.run(120); // escudo de nascimento acaba
  // Lado a lado no chão do meio (servidor é a autoridade: o teste arruma a cena lá).
  const place = (p: string, x: number) => { const t = m.sw.entity(`fighter-${p}`).write(Transform2D); t.x = x; t.y = 12 * 18 + 6; m.sw.entity(`fighter-${p}`).write(RigidBody2D).velocity = { x: 0, y: 0 }; };
  place('p1', 360);
  place('p2', 420);
  m.run(30);
  m.a.client.input.set('aim', [1, 0]);
  m.a.client.input.set('fire', true);
  m.run(40);
  assert.ok(fighter(m.sw, 'p2').hp < 5, `p2 took damage (hp ${fighter(m.sw, 'p2').hp})`);
  for (let i = 0; i < 20 && fighter(m.sw, 'p2').deaths === 0; i++) { place('p2', m.sw.entity('fighter-p1').read(Transform2D).x + 60); m.run(15); }
  m.a.client.input.set('fire', false);
  assert.equal(fighter(m.sw, 'p2').deaths, 1);
  assert.equal(fighter(m.sw, 'p1').kills, 1);
  assert.ok(fighter(m.sw, 'p2').respawn > 0, 'dead for a while');
  m.run(130);
  assert.equal(fighter(m.sw, 'p2').respawn, 0);
  assert.equal(fighter(m.sw, 'p2').hp, 5);
  assert.ok(fighter(m.sw, 'p2').invulnerable > 0, 'spawn shield');
  m.run(30);
  assert.equal(fighter(m.b.world, 'p1').kills, 1, 'p2 sees the score from the server');
});

test('rifle (instant shot, lag compensated) and knife: p1 hits p2 on the server with each', async () => {
  const m = await match();
  m.run(120); // escudo de nascimento acaba
  const place = (p: string, x: number) => { const t = m.sw.entity(`fighter-${p}`).write(Transform2D); t.x = x; t.y = 12 * 18 + 6; m.sw.entity(`fighter-${p}`).write(RigidBody2D).velocity = { x: 0, y: 0 }; };
  place('p1', 360);
  place('p2', 420); // os dois no mesmo poço do meio (colunas 18–23), sem bloco entre eles
  m.run(30);
  m.a.client.input.press('swap');
  m.run(20);
  assert.equal(m.sw.entity('gun-p1').read(Gun).weapon, 'rifle');
  m.a.client.input.set('aim', [1, 0]);
  m.a.client.input.press('fire');
  m.run(3);
  assert.ok(m.a.world.query(Tracer).length === 1, 'the shooter sees the tracer right away (predicted)');
  m.run(20);
  assert.equal(fighter(m.sw, 'p2').hp, 3, `rifle took 2 hp (hp ${fighter(m.sw, 'p2').hp})`);
  assert.ok(m.server.stats.hitsAccepted >= 1, 'the server accepted what p1 saw');
  m.run(150); // knockback e escudo nenhum: só esperar parar
  place('p1', 360);
  place('p2', 375);
  m.run(10);
  const before = fighter(m.sw, 'p2').hp;
  m.a.client.input.press('knife');
  m.run(20);
  assert.equal(fighter(m.sw, 'p2').hp, before - 2, 'knife took 2 hp');
  assert.equal(fighter(m.b.world, 'p2').hp, before - 2, 'p2 sees it too');
});

test('a client cannot give itself kills: the server state wins', async () => {
  const m = await match();
  m.run(30);
  m.a.world.entity('fighter-p1').write(Fighter).kills = 50;
  m.run(10);
  assert.equal(fighter(m.sw, 'p1').kills, 0);
  assert.equal(fighter(m.a.world, 'p1').kills, 0);
});

test('physics regression: falling while pressed against a wall lands on the floor without sinking in (no jitter)', async () => {
  // Antes da distância de contato prevista, afundava ~7 px no chão e voltava aos poucos: no multiplayer, virava tremedeira.
  const w = await openScene(root, { scene: 'arena' });
  w.inject(NetPlayerJoined, { player: 'p1' });
  w.step(40);
  const t = w.entity('fighter-p1').write(Transform2D);
  t.x = 41 * 18 - 9; // encostado na parede da direita
  t.y = 3 * 18;
  w.input.set('move', 1, 'p1');
  let deepest = 0;
  for (let i = 0; i < 60; i++) { w.step(1); deepest = Math.max(deepest, w.entity('fighter-p1').read(Transform2D).y); }
  const rest = 13 * 18 - 12; // topo do chão menos meia altura do colisor (com offset)
  assert.ok(deepest < rest + 0.5, `sank to ${deepest.toFixed(2)}, rests at ${rest}`);
  assert.ok(Math.abs(w.entity('fighter-p1').read(Transform2D).y - rest) < 0.1);
});

test('lobby → room: the lobby scene creates a "fast" room; its rules reach the match on server and client; reaching the kill limit ends and restarts the match', async () => {
  const project = await loadProject(root);
  const clock = createClock();
  const hub = createRoomHub({ rooms: [ArenaRoom], createWorld: async (def, params) => { const w = await createWorld(project, 1); await w.start(def.scene, params); return w; } });
  await hub.ready();
  const net = createLoopback(clock, { latencyMs: 30, seed: 1 });
  hub.connect(net.server);
  const cw = await openScene(root); // a cena inicial: lobby
  const rc = createRoomClient(cw, net.client);
  const run = async (n: number) => { for (let i = 0; i < n; i++) { clock.advance(1000 / 60); hub.tick(); rc.tick(); await new Promise((r) => setImmediate(r)); } };
  await run(400); // o lobby lista as salas a cada 2 s: várias atualizações seguidas
  assert.ok(cw.exists('lobby/rooms/arena-1'), 'the fixed room shows up as a button');
  assert.match(cw.entity('lobby/rooms/arena-1').read(UiButton).label, /Arena 1 +· +0\/6 +· +10 abates/);
  assert.ok(cw.exists('lobby/rooms/arena-2') && cw.exists('lobby/rooms/arena-3'), 'three arenas are always open');
  cw.ui.click('lobby/blitz');
  await run(30);
  assert.equal(rc.phase, 'room');
  const sw = hub.world('arena-4')!; // as três fixas são arena-1..3; a criada pelo lobby é a 4
  for (const w of [sw, cw]) {
    const a = w.entity('arena').read(Arena);
    assert.deepEqual([a.room, a.killLimit, a.respawnTicks, a.gravityScale], ['Rápida', 3, 60, 0.5]);
  }
  assert.equal(sw.entity('fighter-p1').read(RigidBody2D).gravityScale, 0.5, 'low gravity applies to fighters');
  sw.entity('fighter-p1').write(Fighter).kills = 3; // chegou ao limite
  await run(5);
  assert.equal(sw.entity('arena').read(Arena).status, 'over');
  assert.equal(sw.entity('arena').read(Arena).winner, 'p1');
  await run(250);
  assert.equal(sw.entity('arena').read(Arena).status, 'playing');
  assert.equal(fighter(sw, 'p1').kills, 0, 'new match');
});

test('bandwidth: after the first snapshot only changes travel (field-level deltas: ~22% of full state here, measured; the map never travels again)', async () => {
  const m = await match();
  m.run(60);
  const full = JSON.stringify(m.sw.netState()).length;
  const net = (m.a.client as unknown as { stats: { snapshots: number } }).stats;
  const before = { bytes: totalBytes(), snaps: net.snapshots };
  m.a.client.input.set('move', 1);
  m.b.client.input.set('fire', true);
  m.run(300); // 5 s: correndo e atirando
  const sent = totalBytes() - before.bytes;
  const snaps = (net.snapshots - before.snaps) * 2; // dois clientes
  assert.ok(m.server.stats.deltas > 0 && m.server.stats.full <= 10, `deltas ${m.server.stats.deltas}, full ${m.server.stats.full}`);
  assert.ok(sent < snaps * full * 0.3, `sent ${sent} bytes for ${snaps} snapshots; full state is ${full} bytes each (${((sent / (snaps * full)) * 100).toFixed(1)}%)`);
  function totalBytes() { return m.links.reduce((n, l) => n + l.stats.bytes, 0); }
});

test('player names: typed in the lobby (saved for the next visit), sent as profile, shown above each fighter and on both scoreboards', async () => {
  const project = await loadProject(root);
  const clock = createClock();
  const hub = createRoomHub({ rooms: [ArenaRoom], createWorld: async (def, params) => { const w = await createWorld(project, 1); await w.start(def.scene, params); return w; } });
  await hub.ready();
  const stores = [memorySaveStore(), memorySaveStore()];
  const clients = await Promise.all(stores.map(async (saves, i) => {
    const net = createLoopback(clock, { latencyMs: 30, seed: i + 1 });
    hub.connect(net.server);
    const world = await openScene(root, { saves });
    return { world, rc: createRoomClient(world, net.client) };
  }));
  const run = async (n: number) => { for (let i = 0; i < n; i++) { clock.advance(1000 / 60); hub.tick(); for (const c of clients) c.rc.tick(); await new Promise((r) => setImmediate(r)); } };
  const [a, b] = clients as [typeof clients[0], typeof clients[0]];
  await run(5);
  assert.equal(a.world.ui.focused(), 'lobby/name', 'the name field has focus when the lobby opens');
  a.world.ui.type('lobby/name', '  Sergio ');
  b.world.ui.type('lobby/name', 'Ana\u0007');
  await run(2);
  a.world.ui.submit('lobby/name'); // Enter = entrar rápido
  await run(40);
  b.world.ui.click('lobby/quick');
  await run(60);
  assert.deepEqual([a.rc.phase, b.rc.phase], ['room', 'room']);
  const sw = hub.world('arena-1')!;
  for (const w of [sw, a.world, b.world]) {
    assert.deepEqual([fighter(w, 'p1').name, fighter(w, 'p2').name], ['Sergio', 'Ana'], 'cleaned by the server, same everywhere');
    assert.deepEqual([w.entity('fighter-p1').read(Label2D).text, w.entity('fighter-p2').read(Label2D).text], ['Sergio', 'Ana']);
  }
  assert.equal(a.world.entity('fighter-p1').read(Label2D).owner, 'p1', 'the renderer swaps colors on the label of the local player');
  const board = (w: World) => w.entity('hud/board').read(UiText).text;
  assert.match(board(a.world), /^› Sergio 0\/0$/m);
  assert.match(board(a.world), /^Ana 0\/0$/m);
  assert.match(board(b.world), /^› Ana 0\/0$/m);
  assert.match(board(b.world), /^Sergio 0\/0$/m);
  // Próxima visita: o lobby abre com o nome salvo.
  const again = await openScene(root, { saves: stores[0]! });
  assert.equal(again.entity('lobby/name').read(UiInput).value, 'Sergio');
  assert.equal(again.saves.load(PlayerSave).name, 'Sergio');
});

test('player names: no name typed means the fighter is called by its color', async () => {
  const w = await openScene(root, { scene: 'arena' });
  w.inject(NetPlayerJoined, { player: 'p2', profile: ArenaRoom.resolveProfile({ name: '   ' }) });
  w.step(1);
  assert.equal(fighter(w, 'p2').name, 'blue');
  assert.equal(w.entity('fighter-p2').read(Label2D).text, 'blue');
});

test('interpolation: the other player slides smoothly on my screen (no correction jumps) even zigzagging over a jittery link', async () => {
  const clock = createClock();
  const sw = await openScene(root, { scene: 'arena' });
  const server = createNetServer(sw);
  const cs: Array<{ world: World; client: NetClient }> = [];
  for (const seed of [1, 2]) {
    const net = createLoopback(clock, { latencyMs: 50, jitterMs: 20, seed });
    server.connect(net.server);
    const world = await openScene(root, { scene: 'arena' });
    cs.push({ world, client: createNetClient(world, net.client) });
  }
  const tick = () => { clock.advance(1000 / 60); server.tick(); for (const c of cs) c.client.tick(); };
  for (let i = 0; i < 150; i++) tick();
  const [me, other] = cs as [typeof cs[0], typeof cs[0]];
  const shown: number[] = [];
  for (let i = 0; i < 400; i++) {
    if (i % 23 === 0) other.client.input.set('move', Math.floor(i / 23) % 2 ? -1 : 1);
    tick();
    shown.push(me.world.entity('fighter-p2').read(Transform2D).x + (me.world.visualOffsets.get('fighter-p2')?.x ?? 0));
  }
  const worst = Math.max(...shown.slice(1).map((v, i) => Math.abs(v - shown[i]!)));
  assert.ok(worst < 2.6, `biggest on-screen step of the other fighter ${worst.toFixed(2)} px/tick (walk speed ≈ 2.2; extrapolation gave ~6.5)`);
  assert.equal(me.client.stats.corrections, 0, 'remote fighters are drawn from server positions, never corrected');
});

test('interpolation under heavy jitter: no teleports of the other fighter; their bullets only show once they exist in the past you are seeing, leaving the gun you see', async () => {
  const clock = createClock();
  const sw = await openScene(root, { scene: 'arena' });
  const server = createNetServer(sw);
  const cs: Array<{ world: World; client: NetClient }> = [];
  for (const seed of [1, 2]) {
    const net = createLoopback(clock, { latencyMs: 45, jitterMs: 150, seed });
    server.connect(net.server);
    const world = await openScene(root, { scene: 'arena' });
    cs.push({ world, client: createNetClient(world, net.client) });
  }
  const tick = () => { clock.advance(1000 / 60); server.tick(); for (const c of cs) c.client.tick(); };
  for (let i = 0; i < 200; i++) tick();
  const [me, bot] = cs as [typeof cs[0], typeof cs[0]];
  const shown = (id: string) => { const t = me.world.entity(id).read(Transform2D); const o = me.world.visualOffsets.get(id); return { x: t.x + (o?.x ?? 0), y: t.y + (o?.y ?? 0) }; };
  let prev: { x: number; y: number } | null = null;
  let worst = 0;
  let farBullets = 0;
  const seen = new Set<string>();
  for (let i = 0; i < 900; i++) {
    if (i % 37 === 0) bot.client.input.set('move', [1, -1, 0][Math.floor(i / 37) % 3]!);
    if (i % 50 === 0) bot.client.input.press('jump');
    bot.client.input.set('aim', [i % 200 < 100 ? -1 : 1, 0]);
    bot.client.input.set('fire', i % 90 < 10);
    tick();
    const p = shown('fighter-p2');
    if (prev) worst = Math.max(worst, Math.hypot(p.x - prev.x, p.y - prev.y));
    prev = p;
    for (const e of me.world.query()) {
      if (!e.id.startsWith('bullet-p2-') || seen.has(e.id) || me.world.visualHidden.has(e.id)) continue;
      seen.add(e.id);
      const b = shown(e.id), g = shown('gun-p2');
      // Cano (10 px) + até um intervalo de snapshot de voo (~17 px) + braço da arma: aparece a menos de 40 px.
      if (Math.hypot(b.x - g.x, b.y - g.y) > 40) farBullets++;
    }
  }
  assert.ok(worst < 12, `biggest on-screen step of the other fighter ${worst.toFixed(1)} px (a teleport is > 12)`);
  assert.ok(seen.size > 0, 'the other player\'s bullets do show up');
  assert.equal(farBullets, 0, 'no bullet pops up away from the gun you see');
});

test('getting shot: the bullet that hits you is on your screen, next to you (other players\' bullets are drawn in your present)', async () => {
  const clock = createClock();
  const sw = await openScene(root, { scene: 'arena' });
  const server = createNetServer(sw);
  const cs: Array<{ world: World; client: NetClient }> = [];
  for (const seed of [1, 2]) {
    const net = createLoopback(clock, { latencyMs: 57, jitterMs: 10, seed }); // ~115 ms de RTT, como no servidor de produção
    server.connect(net.server);
    const world = await openScene(root, { scene: 'arena' });
    cs.push({ world, client: createNetClient(world, net.client) });
  }
  const run = (n: number, each?: () => void) => { for (let i = 0; i < n; i++) { clock.advance(1000 / 60); server.tick(); for (const c of cs) c.client.tick(); each?.(); } };
  run(150);
  const [shooter, me] = cs as [typeof cs[0], typeof cs[0]];
  const place = (p: string, x: number) => { const t = sw.entity(`fighter-${p}`).write(Transform2D); t.x = x; t.y = 12 * 18 + 6; sw.entity(`fighter-${p}`).write(RigidBody2D).velocity = { x: 0, y: 0 }; };
  const shown = (id: string) => { const t = me.world.entity(id).read(Transform2D); const o = me.world.visualOffsets.get(id); return { x: t.x + (o?.x ?? 0), y: t.y + (o?.y ?? 0) }; };
  const hits: Array<number | null> = [];
  for (let round = 0; round < 6; round++) {
    place('p1', 330);
    place('p2', 420 + (round % 3) * 30);
    run(40);
    shooter.client.input.set('aim', [1, 0]);
    shooter.client.input.set('fire', true);
    me.client.input.set('move', round % 2 ? 1 : -1); // fugindo ou indo de encontro
    let hp = fighter(me.world, 'p2').hp;
    const lastSeen = new Map<string, number>();
    run(60, () => {
      const at = shown('fighter-p2');
      for (const e of me.world.query()) if (e.id.startsWith('bullet-p1-') && !me.world.visualHidden.has(e.id)) { const b = shown(e.id); lastSeen.set(e.id, Math.hypot(b.x - at.x, b.y - at.y)); }
      const now = fighter(me.world, 'p2').hp;
      if (now < hp) {
        const gone = [...lastSeen].filter(([id]) => !me.world.exists(id)).map(([, d]) => d);
        hits.push(gone.length ? Math.min(...gone) : null);
        for (const [id] of lastSeen) if (!me.world.exists(id)) lastSeen.delete(id);
      }
      hp = now;
    });
    shooter.client.input.set('fire', false);
    me.client.input.set('move', 0);
    run(30);
    const f = sw.entity('fighter-p2').write(Fighter);
    f.hp = f.maxHp;
  }
  assert.ok(hits.length >= 4, `p2 got hit (${hits.length} times)`);
  assert.equal(hits.filter((d) => d === null).length, 0, 'no hit from a bullet you never saw');
  // Corpo do lutador (~10 px) + um tick de voo: perto é < 24 px. No máximo 1 em cada 4 sai mais longe (bala ainda alcançando o presente).
  const far = hits.filter((d) => d !== null && d > 24).length;
  assert.ok(far <= Math.floor(hits.length / 4), `bullets far from you when they hit: ${hits.map((d) => d?.toFixed(0)).join(' ')}`);
});
