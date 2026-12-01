import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NET_DEFAULTS, defineConfig, effectiveNet, netConfigProblem, netSettings } from '@vibe-engine/core';

test('defineConfig validates keys, dimension, tickRate, startScene, input and gravity', () => {
  const ok = defineConfig({ dimension: '2d', tickRate: 30, startScene: 'level-1', input: './src/controls.input.ts', physics: { gravity: [0, 980] } });
  assert.equal(ok.tickRate, 30);
  assert.throws(() => defineConfig({ dimension: '2d', scenes: [] } as never), /unknown key 'scenes'/);
  assert.throws(() => defineConfig({ dimension: '4d' } as never), /dimension: expected '2d' or '3d'/);
  assert.throws(() => defineConfig({ dimension: '2d', tickRate: 0 }), /tickRate: expected a positive integer/);
  assert.throws(() => defineConfig({ dimension: '2d', startScene: 'Level1' }), /startScene: expected a kebab-case/);
  assert.throws(() => defineConfig({ dimension: '2d', input: './keys.ts' }), /\*\.input\.ts/);
  assert.throws(() => defineConfig({ dimension: '2d', physics: { gravity: [0, 1, 2] } }), /physics\.gravity: expected \[x, y\]/);
  defineConfig({ dimension: '2d', net: { lagCompensation: false } });
  defineConfig({ dimension: '2d', net: { lagCompensation: { maxTicks: 20, tolerance: { px: 24 } } } });
  assert.throws(() => defineConfig({ dimension: '2d', net: { lagCompensation: { maxTicks: -1 } } }), /net\.lagCompensation: expected false or/);
  assert.throws(() => defineConfig({ dimension: '2d', net: { lagCompensation: true as never } }), /net\.lagCompensation/);
  defineConfig({ dimension: '3d', audio: { volumes: { sfx: 0.8 }, refDistance: 4, maxDistance: 40, rolloff: 1.5 } });
  assert.throws(() => defineConfig({ dimension: '2d', audio: { volumes: { sfx: 2 } } }), /audio: expected/);
  assert.throws(() => defineConfig({ dimension: '2d', audio: { refDistance: 100, maxDistance: 50 } }), /maxDistance\?: number ≥ refDistance/);
  assert.throws(() => defineConfig({ dimension: '2d', audio: { rollof: 1 } as never }), /audio: expected/);
});

test('ui theme: known keys and props, states one level deep', () => {
  const ok = defineConfig({ dimension: '2d', ui: { font: 'fonts/pixel', color: '#fff', styles: { button: { size: 18, skin: 'ui/button', skinScale: 3, hover: { scale: 1.04 }, pressed: { scale: 0.96 } }, 'big-title': { size: 40, enter: 'pop' } } } });
  assert.equal(ok.ui!.styles!.button!.size, 18);
  assert.throws(() => defineConfig({ dimension: '2d', ui: { colour: '#fff' } as never }), /ui: unknown key 'colour'/);
  assert.throws(() => defineConfig({ dimension: '2d', ui: { styles: { button: { sise: 3 } as never } } }), /ui: styles.button: unknown property 'sise'/);
  assert.throws(() => defineConfig({ dimension: '2d', ui: { styles: { button: { hover: { hover: {} } } as never } } }), /styles.button.hover: unknown property 'hover'/);
  assert.throws(() => defineConfig({ dimension: '2d', ui: { styles: { button: { enter: 'spin' } as never } } }), /styles.button.enter: invalid value "spin"/);
  assert.throws(() => defineConfig({ dimension: '2d', ui: { styles: { Title: {} } } }), /kebab-case/);
});

test('net config: every field validated with the field name; netSettings turns it into client/server options; effectiveNet fills the defaults', () => {
  const bad = (net: unknown, re: RegExp) => assert.throws(() => defineConfig({ dimension: '2d', net: net as never }), re);
  bad({ snapshotHz: 30 }, /net: unknown key 'snapshotHz'/);
  bad({ snapshotRate: 0 }, /net\.snapshotRate/);
  bad({ interpolation: { delayMs: -5 } }, /net\.interpolation/);
  bad({ interpolation: true }, /net\.interpolation/);
  bad({ smoothing: { teleport: { px: 'far' } } }, /net\.smoothing/);
  bad({ input: { targetBuffer: 1.5 } }, /net\.input/);
  bad({ port: 'x' }, /net\.port/);
  bad({ prediction: { remote: 'guess' } }, /net\.prediction/);
  bad({ lagCompensation: { mode: 'trust' } }, /net\.lagCompensation/);
  bad({ transport: 'udp' }, /net\.transport/);
  bad({ rtc: { ports: [5000, 4000] } }, /net\.rtc/);
  bad({ transport: 'p2p' }, /net\.p2p: transport 'p2p' needs/);
  bad({ transport: 'p2p', p2p: { app: 'chess' } }, /net\.p2p: expected/); // curto demais: dividiria as salas com qualquer outro programa
  bad({ transport: 'p2p', p2p: { app: 'x'.repeat(65) } }, /net\.p2p: expected/);
  bad({ transport: 'p2p', p2p: { app: 'my-game-3f9a6c1e7b2d4a80', maxPeers: 1 } }, /net\.p2p: expected/);
  assert.equal(netConfigProblem({ transport: 'p2p', p2p: { app: 'my-game-3f9a6c1e7b2d4a80', maxPeers: 8 } }), null);
  assert.equal(netSettings({ net: { transport: 'p2p', p2p: { app: 'my-game-3f9a6c1e7b2d4a80' }, rtc: { udpMux: true } } }).server.rtc, undefined, 'p2p has no WebRTC server');
  assert.equal(netSettings({ net: { rtc: { udpMux: true } } }).server.rtc, undefined, 'rtc only with transport webrtc');
  assert.deepEqual(netSettings({ net: { transport: 'webrtc', rtc: { ports: [40000, 40000], udpMux: true, iceServers: ['stun:stun.example:3478'] } } }).server.rtc, { ports: [40000, 40000], udpMux: true, iceServers: [{ urls: 'stun:stun.example:3478' }] });
  assert.deepEqual(netSettings({ net: { lagCompensation: { mode: 'rewind', maxRewindMs: 250 } } }).server.lagCompensation, { mode: 'rewind', maxTicks: 15 });

  assert.deepEqual(netSettings({ net: {} }), { client: {}, server: {} }, 'nothing set: engine defaults everywhere');
  const s = netSettings({ tickRate: 60, net: { snapshotRate: 30, interpolation: { delayMs: 50 }, smoothing: { teleport: { px: 64 } }, input: { targetBuffer: 3 }, lagCompensation: false } });
  assert.deepEqual(s, { client: { interpolationTicks: 3, smoothMax: { px: 64 }, targetBuffer: 3 }, server: { snapshotEvery: 2, lagCompensation: false } });
  assert.equal(netSettings({ net: { snapshotRate: 30 } }).client.interpolationTicks, 4, 'no delayMs: two snapshot intervals, following the snapshot rate');
  assert.deepEqual(netSettings({ net: { interpolation: { maxMs: 200, extrapolateMs: 50 } } }).client, { interpolationMaxTicks: 12, extrapolateTicks: 3 });
  assert.equal(netSettings({ net: { interpolation: false } }).client.interpolationTicks, 0);
  assert.equal(netSettings({ tickRate: 30, net: { snapshotRate: 30 } }).server.snapshotEvery, 1, 'rate in Hz, converted with the tick rate');
  assert.equal(netSettings({ net: { snapshotEvery: 4, snapshotRate: 60 } }).server.snapshotEvery, 1, 'snapshotRate wins over snapshotEvery');

  const e = effectiveNet({ net: {} });
  assert.deepEqual(e, { snapshotEvery: NET_DEFAULTS.snapshotEvery, snapshotsPerSecond: 20, interpolation: { ticks: 6, ms: 100, maxMs: 250, extrapolateMs: 100 }, teleport: { px: 48, m: 2 }, targetBuffer: 2, inputRedundancy: 3, prediction: { skipWhenMatching: true, tolerance: 0.01, remote: 'extrapolate' }, lagCompensation: { mode: 'validate', maxTicks: 30, tolerance: { px: 32, m: 1 } } });
  assert.equal(effectiveNet({ net: { interpolation: false } }).interpolation, false);
});
