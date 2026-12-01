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

test('net bench: measures what players feel; same seed, same match; TCP loss shows up as others drawn further in the past', async () => {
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
  assert.ok(lossy.json.interpDelayMs.mean > a.json.interpDelayMs.mean * 1.5, `TCP loss pushes the interpolation back (${a.json.interpDelayMs.mean} → ${lossy.json.interpDelayMs.mean} ms)`);
  assert.equal((await bench('--mode', 'tcp')).json.error.code, 'usage');
});
