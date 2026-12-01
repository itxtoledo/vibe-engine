/**
 * Lag compensation (#46): tiro instantâneo com `by`. O alvo inverte a direção bem na
 * hora do tiro; quem atira, a 160 ms de RTT, ainda o vê no caminho antigo. Com lag
 * compensation o acerto que ele viu vale; sem ela, o servidor erra; acerto inventado
 * (posição por onde o alvo nunca passou) é recusado.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World, defineComponent, defineInput, defineListener, defineScene, defineSystem, t } from '@vibe-engine/core';
import { Collider2D, Transform2D, raycast } from '@vibe-engine/2d';
import { NetOwner, NetPlayerJoined, createClock, createLoopback, createNetClient, createNetServer, type Link, type NetServerOptions } from '@vibe-engine/net';

const controls = defineInput({ move: { type: 'axis' }, fire: { type: 'button' } });
const Shooter = defineComponent('LcShooter', { owner: t.string(), hits: t.int() });
const Runner = defineComponent('LcRunner', { owner: t.string() });
const FROM = { x: 0, y: 100 };
/** Alvo com `NetOwner`: desenhado no passado (interpolado) na tela do atirador. */
let owned = false;
const RAY = { from: FROM, dir: { x: 1, y: 0 }, range: 300 };

const scene = defineScene({
  systems: [
    // Antes do movimento: o raio vê o mundo como estava na tela no começo do tick.
    defineSystem('lc.gun', {
      before: ['lc.move'],
      query: [Shooter],
      update({ entities, world, inputOf }) {
        for (const e of entities) {
          const s = e.write(Shooter);
          if (!inputOf(s.owner).pressed('fire')) continue;
          const hit = raycast(world, { ...RAY, ignore: [e.id], by: s.owner });
          if (hit?.entity.startsWith('runner-')) s.hits++;
        }
      },
    }),
    defineSystem('lc.move', {
      query: [Runner, Transform2D],
      update({ entities, inputOf }) {
        for (const e of entities) e.write(Transform2D).y += inputOf(e.read(Runner).owner).axis('move') * 3;
      },
    }),
  ],
  listeners: [defineListener('lc.join', (on) => on(NetPlayerJoined, ({ player }, { world }) => {
    if (player === 'p1') world.spawn('shooter-p1', [Transform2D(FROM), Collider2D.box({ width: 8, height: 8 }), Shooter({ owner: 'p1' })]);
    else world.spawn(`runner-${player}`, [Transform2D({ x: 100, y: 40 }), Collider2D.box({ width: 6, height: 6 }), Runner({ owner: player }), ...(owned ? [NetOwner({ player })] : [])]);
  }))],
  setup() {},
});

const newWorld = async () => {
  const w = new World({ seed: 5, input: controls, scenes: { scene } });
  await w.start('scene');
  return w;
};

/** `tamper`: mexe nas mensagens que o atirador manda (para forjar acertos). */
async function match(opts: NetServerOptions, tamper?: (m: { t: string; hits?: unknown }) => void) {
  const clock = createClock();
  const sw = await newWorld();
  const server = createNetServer(sw, opts);
  const peers = await Promise.all([1, 2].map(async (seed) => {
    const net = createLoopback(clock, { latencyMs: 80, seed });
    server.connect(net.server);
    const link: Link = tamper && seed === 1 ? { ...net.client, send: (m) => { tamper(m as { t: string }); net.client.send(m); }, get closed() { return net.client.closed; } } : net.client;
    const world = await newWorld();
    return { world, client: createNetClient(world, link) };
  }));
  const [shooter, runner] = peers as [typeof peers[0], typeof peers[0]];
  const tick = () => { clock.advance(1000 / 60); server.tick(); for (const p of peers) p.client.tick(); };
  for (let i = 0; i < 40; i++) tick();
  assert.equal(shooter.client.player, 'p1');
  assert.ok(sw.exists('runner-p2') && shooter.world.exists('runner-p2'));
  return { sw, server, shooter, runner, tick };
}

const serverY = (w: World) => w.entity('runner-p2').read(Transform2D).y;
/** Na tela do atirador (posição + correção suave): o alvo (6 px de altura) cruza a linha do tiro. */
const seen = (w: World) => Math.abs(serverY(w) + (w.visualOffsets.get('runner-p2')?.y ?? 0) - FROM.y) <= 3;

/** O alvo desce e volta a subir 6 px antes da linha do tiro; o atirador atira quando o vê na linha. */
async function shootAtReversal(opts: NetServerOptions) {
  const m = await match(opts);
  m.runner.client.input.set('move', 1);
  let fired = false;
  let peak = 0;
  for (let i = 0; i < 150; i++) {
    // O corredor decide na tela dele (que roda à frente do servidor): o servidor aplica no mesmo tick.
    if (serverY(m.runner.world) >= 88) m.runner.client.input.set('move', -1);
    if (!fired && seen(m.shooter.world)) { m.shooter.client.input.press('fire'); fired = true; }
    m.tick();
    peak = Math.max(peak, serverY(m.sw));
  }
  assert.ok(fired, 'the shooter saw the runner cross the line');
  return { ...m, peak };
}

test('lag compensation: a shot that hit on the shooter screen counts on the server even though the target already turned back', async () => {
  const m = await shootAtReversal({});
  assert.ok(m.peak + 3 < 100, `the runner never reached the line on the server (peak y ${m.peak})`);
  assert.equal(m.sw.entity('shooter-p1').read(Shooter).hits, 1);
  assert.equal(m.server.stats.hitsAccepted, 1);
  // E o cliente do atirador termina igual ao servidor.
  assert.equal(m.shooter.world.entity('shooter-p1').read(Shooter).hits, 1);
});

test('without lag compensation the same shot misses on the server', async () => {
  const m = await shootAtReversal({ lagCompensation: false });
  assert.equal(m.sw.entity('shooter-p1').read(Shooter).hits, 0);
  assert.equal(m.server.stats.hitsAccepted, 0);
});

test('a forged hit (target claimed where it never was) is refused', async () => {
  const forge = (msg: { t: string; hits?: unknown }) => { if (msg.t === 'input' && msg.hits) msg.hits = [[{ entity: 'runner-p2', at: { x: 100, y: 100, z: 0 } }]]; };
  const m = await match({}, forge);
  // Alvo parado em y = 40, longe da linha; o atirador atira no vazio mas diz que acertou.
  for (let i = 0; i < 10; i++) m.tick();
  m.shooter.client.input.press('fire');
  // O cliente manda o tiro com a lista de acertos vazia; o forjador troca pelo alvo na linha.
  for (let i = 0; i < 30; i++) m.tick();
  assert.equal(serverY(m.sw), 40);
  assert.equal(m.sw.entity('shooter-p1').read(Shooter).hits, 0);
  assert.equal(m.server.stats.hitsRejected, 1);
});

test('rewind mode: the server puts other players back where the shooter drew them (interpolated) and ignores what the client claims', async () => {
  owned = true;
  try {
    // O alvo atravessa a linha do tiro e segue; o atirador o vê na linha ~20 ticks depois do servidor.
    const crossing = async (lagCompensation: NonNullable<NetServerOptions['lagCompensation']>) => {
      const m = await match({ lagCompensation });
      m.runner.client.input.set('move', 1);
      let fired = -1;
      for (let i = 0; i < 120; i++) {
        if (fired < 0 && seen(m.shooter.world)) { m.shooter.client.input.press('fire'); fired = i; }
        m.tick();
      }
      assert.ok(fired >= 0, 'the shooter saw the runner on the line');
      return m.sw.entity('shooter-p1').read(Shooter).hits;
    };
    assert.equal(await crossing(false), 0, 'without lag compensation the runner is long gone on the server');
    assert.equal(await crossing({ mode: 'rewind' }), 1, 'rewind: the shot the shooter saw counts');

    // Trapaça dentro da tolerância do modo validate (28 px da linha): no rewind não vale.
    const forge = (msg: { t: string; hits?: unknown }) => { if (msg.t === 'input' && msg.hits) msg.hits = [[{ entity: 'runner-p2', at: { x: 100, y: 100, z: 0 } }]]; };
    for (const [mode, expected] of [['validate', 1], ['rewind', 0]] as const) {
      const f = await match({ lagCompensation: { mode } }, forge);
      f.sw.entity('runner-p2').write(Transform2D).y = 72;
      for (let i = 0; i < 30; i++) f.tick();
      f.shooter.client.input.press('fire');
      for (let i = 0; i < 30; i++) f.tick();
      assert.equal(f.sw.entity('shooter-p1').read(Shooter).hits, expected, `${mode}: forged hit 28 px away`);
    }
  } finally {
    owned = false;
  }
});
