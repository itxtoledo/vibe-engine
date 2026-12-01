import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '@vibe-engine/cli';

const here = fileURLToPath(new URL('.', import.meta.url));
const shooter = join(here, '../../../templates/shooter-2d-pvp');

async function bench(...argv: string[]) {
  const out: string[] = [];
  const code = await main(['net', 'bench', '--seconds', '6', ...argv, '--json'], { cwd: shooter, stdout: (s) => out.push(s), stderr: () => {} });
  return { code, json: JSON.parse(out.join('\n')) };
}

test('net bench: measures what players feel; same seed, same match; with TCP loss others stay ~100 ms in the past (stalls are extrapolated, not waited for)', async () => {
  const a = await bench();
  assert.equal(a.code, 0, JSON.stringify(a.json));
  assert.equal(a.json.scene, 'arena');
  assert.equal(a.json.unit, 'px');
  assert.ok(a.json.remote.maxStep > 0, 'the other fighter moved on screen');
  assert.ok(a.json.interpDelayMs.mean >= 90 && a.json.interpDelayMs.mean <= 120, `others ~100 ms in the past, got ${a.json.interpDelayMs.mean}`);
  assert.ok(a.json.bytesPerSecond.down > 0 && a.json.resimTicksPerSnapshot > 0);
  const b = await bench();
  assert.deepEqual([b.json.corrections, b.json.remote.maxStep, b.json.bytesPerSecond], [a.json.corrections, a.json.remote.maxStep, a.json.bytesPerSecond], 'deterministic (virtual clock, seeded network and input)');
  const lossy = await bench('--loss', '3', '--jitter', '20');
  assert.ok(lossy.json.lost > 0 && lossy.json.stalls > 0);
  // Antes (máximo dos intervalos, sem teto) a perda levava os outros para ~390 ms no passado.
  assert.ok(lossy.json.interpDelayMs.mean <= a.json.interpDelayMs.mean * 1.2, `TCP loss does not push others into the past (${a.json.interpDelayMs.mean} → ${lossy.json.interpDelayMs.mean} ms)`);
  assert.ok(lossy.json.interpDelayMs.max <= 250, 'never past the 250 ms cap');
  assert.equal((await bench('--mode', 'tcp')).json.error.code, 'usage');
});

test('net settings from vibe.config.ts reach the client and the server (generated entries and the bench)', async () => {
  const { entryCode, serverEntryCode } = await import('../src/vite-plugin.ts');
  const config = { dimension: '2d' as const, net: { snapshotRate: 60 } };
  assert.match(entryCode(config, shooter), /createRoomClient\([^\n]*\.\.\.netSettings\(config\)\.client/);
  assert.match(serverEntryCode(config, shooter), /\.\.\.netSettings\(config\)\.server/);

  const { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
  const root = mkdtempSync(join(here, '.tmp-netcfg-'));
  try {
    cpSync(shooter, root, { recursive: true, filter: (f) => !f.includes('node_modules') && !f.includes('.vibe') });
    const file = join(root, 'vibe.config.ts');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/net: \{/, 'net: { snapshotRate: 60, interpolation: { delayMs: 50 },'));
    const out: string[] = [];
    await main(['net', 'bench', '--seconds', '4', '--json'], { cwd: root, stdout: (s) => out.push(s), stderr: () => {} });
    const r = JSON.parse(out.join(''));
    assert.equal(r.conditions.snapshotEvery, 1, JSON.stringify(r));
    assert.ok(r.interpDelayMs.mean >= 45 && r.interpDelayMs.mean < 90, `50 ms from the config (plus the adaptive margin), not the 100 ms default; got ${r.interpDelayMs.mean}`);
    const info: string[] = [];
    await main(['info', '--json'], { cwd: root, stdout: (s) => info.push(s), stderr: () => {} });
    assert.deepEqual(JSON.parse(info.join('')).net.interpolation, { ticks: 3, ms: 50, maxMs: 250, extrapolateMs: 100 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('net bench --mode unreliable: with datagrams, 5% loss feels like no loss (no stall, no extra past, no extra jerk)', async () => {
  const clean = await bench('--mode', 'unreliable', '--latency', '57', '--jitter', '20');
  const lossy = await bench('--mode', 'unreliable', '--latency', '57', '--jitter', '20', '--loss', '5');
  const tcp = await bench('--latency', '57', '--jitter', '20', '--loss', '5');
  assert.ok(lossy.json.lost > 0);
  assert.ok(lossy.json.interpDelayMs.mean <= clean.json.interpDelayMs.mean * 1.1, `past: ${clean.json.interpDelayMs.mean} → ${lossy.json.interpDelayMs.mean} ms`);
  assert.ok(lossy.json.own.maxJerk <= clean.json.own.maxJerk * 1.2, `own jerk ${clean.json.own.maxJerk} → ${lossy.json.own.maxJerk}`);
  assert.ok(tcp.json.own.maxJerk > lossy.json.own.maxJerk, `TCP with the same loss jerks more (${tcp.json.own.maxJerk} vs ${lossy.json.own.maxJerk})`);
});

test("build with net.transport 'webrtc': node-datachannel stays out of the bundle and goes into the Docker image with the UDP port", async () => {
  const { dockerfile } = await import('../src/web.ts');
  const d = dockerfile({ datachannel: '0.33.7', ports: [40000, 40000] });
  assert.match(d, /RUN npm install --omit=dev --no-save node-datachannel@0\.33\.7/);
  assert.match(d, /EXPOSE 8080 40000\/udp/);
  assert.doesNotMatch(dockerfile(null), /node-datachannel|udp/);
});
