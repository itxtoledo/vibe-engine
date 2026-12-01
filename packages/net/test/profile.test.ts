/** Perfil do jogador ao entrar: validado no servidor pelo `profile` da sala, entregue em NetPlayerJoined, guardado para a volta. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World, createEventFeed, defineComponent, defineInput, defineListener, defineScene, t } from '@vibe-engine/core';
import { MAX_PROFILE_BYTES, NetFailed, NetJoinRoom, NetPlayerBack, NetPlayerJoined, createClock, createLoopback, createRoomClient, createRoomHub, defineRoom, type Link } from '@vibe-engine/net';

const Tag = defineComponent('ProfileTag', { owner: t.string(), name: t.string() });
const arena = defineScene({
  systems: [],
  listeners: [defineListener('profile-test.join', (on) => {
    on(NetPlayerJoined, ({ player, profile }, { world }) => world.spawn(`tag-${player}`, [Tag({ owner: player, name: String(profile?.name ?? '') })]));
  })],
  setup() {},
});
const lobby = defineScene({ systems: [], setup() {} });
const Named = defineRoom('named', { scene: 'arena', maxPlayers: 4, profile: { name: t.string({ maxLength: 8, default: 'anon' }), level: t.int({ min: 0 }) } });
const Free = defineRoom('free', { scene: 'arena', maxPlayers: 4 });
const newWorld = () => new World({ seed: 1, input: defineInput({ move: { type: 'axis' } }), scenes: { arena, lobby } });

test('profile: the room schema cleans strings (control chars, trim, maxLength), fills defaults and rejects wrong types, unknown fields and big payloads', () => {
  assert.deepEqual(Named.resolveProfile({ name: '  Ser\u0000gio\nBanhos  ' }), { name: 'SergioBa', level: 0 }, 'control chars out, trimmed, cut at 8');
  assert.deepEqual(Named.resolveProfile(undefined), { name: 'anon', level: 0 }, 'missing → defaults');
  assert.deepEqual(Named.resolveProfile({ name: ' \t ' }), { name: 'anon', level: 0 }, 'blank → default');
  assert.throws(() => Named.resolveProfile({ name: 42 }), /profile\.name: expected string/);
  assert.throws(() => Named.resolveProfile({ level: -1 }), /profile\.level: expected >= 0/);
  assert.throws(() => Named.resolveProfile({ admin: true }), /profile\.admin: unknown field/);
  assert.throws(() => Named.resolveProfile(['x']), /expected an object, got array/);
  assert.throws(() => Free.resolveProfile({ bio: 'x'.repeat(MAX_PROFILE_BYTES) }), /too big/);
  assert.deepEqual(Free.resolveProfile({ name: 'Ana', extra: [1, 2] }), { name: 'Ana', extra: [1, 2] }, 'no schema: any small plain JSON');
});

async function setup() {
  const clock = createClock();
  const hub = createRoomHub({ rooms: [Named, Free], version: 'v1', createWorld: async (def, params) => { const w = newWorld(); await w.start(def.scene, params); return w; } });
  await hub.ready();
  const clients: Array<{ world: World; rc: ReturnType<typeof createRoomClient>; failed: () => string[] }> = [];
  async function join(opts: { profile?: Record<string, unknown> } = {}) {
    let link: ReturnType<typeof createLoopback>;
    const connect = (): Link => { link = createLoopback(clock, { latencyMs: 20, seed: clients.length + 1 }); hub.connect(link.server); return link.client; };
    const world = newWorld();
    await world.start('lobby');
    const rc = createRoomClient(world, connect(), { version: 'v1', lobbyScene: 'lobby', reconnect: async () => connect(), ...opts });
    const feed = createEventFeed();
    const failures: string[] = [];
    const c = { world, rc, failed: () => failures, drop: () => link.client.close(), feed: () => failures.push(...feed(world).filter((e) => e.name === NetFailed.id).map((e) => (e.payload as { code: string }).code)) };
    clients.push(c);
    return c;
  }
  const run = async (n: number) => {
    for (let i = 0; i < n; i++) {
      clock.advance(1000 / 60);
      hub.tick();
      for (const c of clients as any[]) { c.rc.tick(); c.feed(); }
      await new Promise((r) => setImmediate(r));
    }
  };
  const serverEvents = (room: string, name: string) => hub.world(room)!.observe({ entityIds: [], sinceFrame: 0 }).events.filter((e) => e.name === name).map((e) => e.payload as any);
  return { hub, join, run, serverEvents };
}

test('profile over loopback: NetJoinRoom carries it, the server validates it and the game gets it in NetPlayerJoined (client sees the result); kept on rejoin', async () => {
  const s = await setup();
  const a = await s.join();
  a.world.inject(NetJoinRoom, { type: 'named', profile: { name: ' Sergio\u0007 ' } });
  await s.run(20);
  assert.equal(a.rc.phase, 'room');
  assert.deepEqual(s.serverEvents('named-1', NetPlayerJoined.id), [{ player: 'p1', profile: { name: 'Sergio', level: 0 } }]);
  assert.equal(a.world.entity('tag-p1').read(Tag).name, 'Sergio', 'client sees what the server made of it');

  a.drop(); // caiu: volta com o token
  await s.run(60);
  assert.equal(a.rc.phase, 'room');
  assert.equal(a.rc.net?.player, 'p1');
  assert.deepEqual(s.serverEvents('named-1', NetPlayerBack.id), [{ player: 'p1', profile: { name: 'Sergio', level: 0 } }], 'the profile from the first join comes back with the player');
  assert.equal(s.hub.world('named-1')!.query(Tag).length, 1);
});

test('profile: createRoomClient({ profile }) is the default; a missing profile gets the defaults; an invalid one is refused with profile-invalid', async () => {
  const s = await setup();
  const a = await s.join({ profile: { name: 'Ana' } });
  const b = await s.join();
  const c = await s.join();
  a.world.inject(NetJoinRoom, { type: 'named' });
  b.world.inject(NetJoinRoom, { type: 'named' });
  c.world.inject(NetJoinRoom, { type: 'named', profile: { name: ['not', 'a', 'string'] } });
  await s.run(30);
  assert.deepEqual(s.serverEvents('named-1', NetPlayerJoined.id).map((e) => e.profile.name).sort(), ['Ana', 'anon']);
  assert.equal(c.rc.phase, 'lobby');
  assert.deepEqual(c.failed(), ['profile-invalid']);
  assert.equal(s.hub.rooms().length, 2, 'no room was created for the refused join');
});
