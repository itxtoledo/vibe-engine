/** O transporte P2P sem rede de verdade: canais de dados em memória no lugar do WebRTC e um `hostPeers` falso no lugar do atyha. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World, createEventFeed, defineInput, defineScene, t } from '@vibe-engine/core';
import { NetJoinRoom, NetJoined, NetListRooms, NetRoomsListed, createRoomClient, createRoomHub, defineRoom, type Link } from '@vibe-engine/net';
import { channelLink, codeFromUrl, roomUrl, startP2pHost, type ChannelLike } from '../src/index.ts';

/** Dois canais ligados entre si: o que um envia chega no outro (como um RTCDataChannel confiável), depois de abrir. */
function channelPair(): [ChannelLike, ChannelLike] {
  type Side = { listeners: { open: Array<() => void>; close: Array<() => void>; error: Array<() => void>; message: Array<(e: { data: unknown }) => void> }; state: string };
  const make = (): Side => ({ listeners: { open: [], close: [], error: [], message: [] }, state: 'connecting' });
  const a = make();
  const b = make();
  const wrap = (me: Side, other: Side): ChannelLike => ({
    get readyState() { return me.state; },
    send: (data) => { queueMicrotask(() => other.listeners.message.forEach((l) => l({ data }))); },
    addEventListener: ((type: keyof Side['listeners'], l: never) => { (me.listeners[type] as unknown[]).push(l); }) as ChannelLike['addEventListener'],
    close: () => { me.state = other.state = 'closed'; other.listeners.close.forEach((l) => l()); },
  });
  queueMicrotask(() => { a.state = b.state = 'open'; a.listeners.open.forEach((l) => l()); b.listeners.open.forEach((l) => l()); });
  return [wrap(a, b), wrap(b, a)];
}

const tick = () => new Promise<void>((r) => setImmediate(r));

test('o link de canal entrega JSON nos dois sentidos e guarda o que foi enviado antes de o canal abrir', async () => {
  const [x, y] = channelPair();
  const a = channelLink(x);
  const b = channelLink(y);
  a.send({ t: 'hello', n: 1 }); // antes de abrir
  await tick();
  assert.deepEqual(b.receive(), [{ t: 'hello', n: 1 }]);
  b.send({ t: 'back' });
  await tick();
  assert.deepEqual(a.receive(), [{ t: 'back' }]);
  a.close();
  assert.equal(a.closed, true);
  assert.equal(b.closed, true, 'o outro lado soube que fechou');
});

test('o link da sala leva o código no fragmento (que nunca vai a um servidor) e volta na forma canônica', () => {
  const url = roomUrl('http://192.168.0.5:5173/?debug', 'HK4M7TRW');
  assert.equal(url, 'http://192.168.0.5:5173/?debug#sala=HK4M7TRW');
  assert.equal(codeFromUrl(url), 'HK4M7TRW');
  assert.equal(codeFromUrl('http://x/#sala=hk4m-7trw'), 'HK4M7TRW');
  assert.equal(codeFromUrl('http://x/'), null);
  assert.equal(codeFromUrl('http://x/#sala=ABC'), null);
});

const lobby = defineScene({ systems: [], setup() {} });
const arena = defineScene({ systems: [], setup() {} });
const Arena = defineRoom('arena', { scene: 'arena', maxPlayers: 2, rules: { killLimit: t.int({ default: 10, min: 1 }) } });
const newWorld = () => new World({ seed: 1, input: defineInput({ move: { type: 'axis' } }), scenes: { arena, lobby } });

/** Um hub como o do jogo e um host P2P com o atyha falso: o teste faz o papel dos convidados que chegam. */
async function setup(opts: { maxPeers?: number; listing?: boolean } = {}) {
  const hub = createRoomHub({ rooms: [Arena], version: 'v1', createWorld: async (def, params) => { const w = newWorld(); await w.start(def.scene, params); return w; } });
  await hub.ready();
  const fake = { opened: [] as string[], listings: [] as unknown[], admit: undefined as undefined | ((meta: unknown) => string | null), onPeer: undefined as undefined | ((peer: unknown) => void), closed: false };
  const host = startP2pHost({
    hub, app: 'test-app-0123456789abcdef', maxPeers: opts.maxPeers ?? 4, ...(opts.listing ? { listing: { name: 'Sala' } } : {}),
    hostPeers: ((o: any) => {
      fake.admit = o.admit; fake.onPeer = o.onPeer;
      queueMicrotask(() => { fake.opened.push('ABCD2345'); o.onOpen?.(); });
      return { code: 'ABCD2345', setListing: (l: unknown) => fake.listings.push(l), close: () => { fake.closed = true; } };
    }) as never,
  });
  const guests: Array<{ world: World; rc: ReturnType<typeof createRoomClient>; feed: ReturnType<typeof createEventFeed>; seen: Array<{ name: string; payload: any }>; link: Link }> = [];
  /** Chega um convidado: um canal confiável em memória, como o que o atyha entrega em `onPeer`. */
  async function guest() {
    const [guestSide, hostSide] = channelPair();
    fake.onPeer!({ reliable: hostSide, pc: { connectionState: 'connected', addEventListener() {} } });
    const link = channelLink(guestSide);
    const world = newWorld();
    await world.start('lobby');
    const g = { world, rc: createRoomClient(world, link, { version: 'v1', lobbyScene: 'lobby' }), feed: createEventFeed(), seen: [] as Array<{ name: string; payload: any }>, link };
    guests.push(g);
    return g;
  }
  const local = (() => { const world = newWorld(); return world.start('lobby').then(() => ({ world, rc: createRoomClient(world, host.local, { version: 'v1', lobbyScene: 'lobby' }) })); })();
  const run = async (n: number) => {
    const me = await local;
    for (let i = 0; i < n; i++) {
      hub.tick(); host.tick(); me.rc.tick();
      for (const g of guests) { g.rc.tick(); for (const e of g.feed(g.world)) g.seen.push(e as never); }
      await tick();
    }
  };
  return { hub, host, fake, guest, run, local };
}

test('um convidado chegando pelo canal vê o lobby do host: lista as salas e entra, com os mesmos eventos do servidor WebSocket', async () => {
  const s = await setup();
  assert.equal(s.host.code, 'ABCD2345');
  const g = await s.guest();
  await s.run(5);
  g.world.inject(NetListRooms, {});
  await s.run(20);
  const listed = g.seen.filter((e) => e.name === NetRoomsListed.id).at(-1)!.payload;
  assert.deepEqual(listed.rooms.map((r: { type: string }) => r.type), ['arena'], 'a sala do jogo (defineRoom) está na lista');
  g.world.inject(NetJoinRoom, { type: 'arena' });
  await s.run(40);
  assert.ok(g.seen.some((e) => e.name === NetJoined.id), 'entrou na sala');
  assert.equal(g.rc.phase, 'room');
});

test('o próprio jogador do host também entra no hub (loopback), e a sala lota em maxPeers recusando antes de abrir a conexão', async () => {
  const s = await setup({ maxPeers: 2 });
  const me = await s.local;
  me.world.inject(NetJoinRoom, { type: 'arena' });
  await s.run(40);
  assert.equal(me.rc.phase, 'room', 'o host joga na própria sala');
  assert.equal(s.fake.admit!({}), null, 'cabe o primeiro convidado');
  await s.guest();
  await s.run(5);
  assert.equal(s.host.peers, 2);
  assert.equal(s.fake.admit!({}), 'sala cheia', 'o segundo já não cabe');
});

test('a lista pública mostra quantos estão conectados e some quando saem', async () => {
  const s = await setup({ listing: true });
  const g = await s.guest();
  await s.run(5);
  assert.deepEqual(s.fake.listings.at(-1), { players: 2 });
  g.link.close();
  await s.run(5);
  assert.deepEqual(s.fake.listings.at(-1), { players: 1 });
});
