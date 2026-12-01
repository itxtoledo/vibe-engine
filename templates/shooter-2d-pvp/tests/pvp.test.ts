/** Testes headless do PvP: 1 servidor + 2 clientes em rede emulada (100 ms de RTT), sem browser. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createWorld, loadProject, openScene } from '@vibe-engine/cli';
import { UiButton, UiInput, UiText, memorySaveStore, type World } from '@vibe-engine/core';
import { Label2D, Tilemap, Transform2D, RigidBody2D } from '@vibe-engine/2d';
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
  assert.match((m.b.world.observe({ entityIds: ['hud/hp'] }).entities['hud/hp']!.UiText as { text: string }).text, /vida ■■■■■/);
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
  assert.match(cw.entity('lobby/rooms/arena-1').read(UiButton).label, /Arena 1 +· +0\/4 +· +10 abates/);
  cw.ui.click('lobby/blitz');
  await run(30);
  assert.equal(rc.phase, 'room');
  const sw = hub.world('arena-2')!;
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

test('bazooka: the server rocket blows a hole in the ground (bedrock stays), p2 falls in, every client sees the hole, a direct hit takes 3 hp', async () => {
  const m = await match();
  m.run(120); // escudo de nascimento acaba
  const place = (p: string, x: number, y: number) => { const t = m.sw.entity(`fighter-${p}`).write(Transform2D); t.x = x; t.y = y; m.sw.entity(`fighter-${p}`).write(RigidBody2D).velocity = { x: 0, y: 0 }; };
  place('p1', 200, 15 * 18 - 12); // no fundo de rocha, à esquerda do bloco das colunas 14–17
  place('p2', 259, 13 * 18 - 12); // em cima do bloco, na coluna 14 (x 252–270)
  m.run(30);
  m.a.client.input.press('swap');
  m.run(10);
  m.a.client.input.press('swap');
  m.run(20);
  assert.equal(m.sw.entity('gun-p1').read(Gun).weapon, 'bazooka', 'Q cycles pistol → rifle → bazooka');
  const tile = (w: World, layer: string, x: number, y: number) => { const tm = w.entity('arena-map').read(Tilemap); return tm.layers.find((l) => l.name === layer)!.tiles[y * tm.width + x]!; };
  assert.ok(tile(m.sw, 'ground', 14, 13) >= 0);
  m.a.client.input.set('aim', [1, 0]);
  m.sw.entity('fighter-p2').write(Fighter).invulnerable = 60; // sem knockback: o teste quer ver p2 cair no buraco
  m.a.client.input.press('fire'); // o foguete passa por baixo de p2 e bate no lado do bloco
  m.run(40);
  assert.equal(tile(m.sw, 'ground', 14, 13), -1, 'hole in the block');
  assert.equal(tile(m.sw, 'ground', 14, 14), -1);
  assert.ok(tile(m.sw, 'ground', 17, 13) >= 0, 'outside the radius stays');
  assert.equal(tile(m.sw, 'bedrock', 14, 15), 29, 'bedrock is indestructible');
  assert.ok(m.sw.entity('fighter-p2').read(Transform2D).y > 15 * 18 - 20, `p2 fell into the hole (y ${m.sw.entity('fighter-p2').read(Transform2D).y})`);
  m.run(30);
  const serverMap = JSON.stringify(m.sw.entity('arena-map').read(Tilemap));
  assert.equal(JSON.stringify(m.b.world.entity('arena-map').read(Tilemap)), serverMap, 'p2 sees the same hole');
  assert.equal(JSON.stringify(m.a.world.entity('arena-map').read(Tilemap)), serverMap, 'the shooter (predicted, then reconciled) too');

  // Agora no mesmo nível: tiro direto.
  place('p2', 262, 15 * 18 - 12);
  m.run(80); // recarga da bazuca
  const before = fighter(m.sw, 'p2').hp;
  m.a.client.input.press('fire');
  m.run(30);
  assert.equal(fighter(m.sw, 'p2').hp, before - 3, `the blast took 3 hp (hp ${fighter(m.sw, 'p2').hp})`);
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
  const board = (w: World) => w.entity('scoreboard').read(UiText).text;
  assert.match(board(a.world), /^> Sergio +0\/0$/m);
  assert.match(board(a.world), /^ {2}Ana +0\/0$/m);
  assert.match(board(b.world), /^> Ana +0\/0$/m);
  assert.match(board(b.world), /^ {2}Sergio +0\/0$/m);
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
