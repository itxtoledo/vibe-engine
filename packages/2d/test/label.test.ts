/** Label2D: o texto acima da entidade é estado (o renderer só lê). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World } from '@vibe-engine/core';
import { Label2D, Transform2D } from '@vibe-engine/2d';

test('Label2D: text, offset and look are component state, observable and in the network state', () => {
  const w = new World();
  w.spawn('fighter-p1', [Transform2D({ x: 10, y: 20 }), Label2D({ text: 'Sergio', owner: 'p1' })]);
  assert.deepEqual(w.entity('fighter-p1').read(Label2D), { text: 'Sergio', offset: { x: 0, y: -16 }, size: 12, color: '#1a1a1a', background: null, owner: 'p1' });
  w.entity('fighter-p1').write(Label2D).text = 'Ana';
  w.step(1);
  assert.equal((w.observe({ entityIds: ['fighter-p1'] }).entities['fighter-p1']!.Label2D as { text: string }).text, 'Ana');
  assert.ok(JSON.stringify(w.netState()).includes('"Ana"'), 'replicated like any component (not local)');
  assert.throws(() => w.spawn('bad', [Label2D({ background: 'red' })]), /background/);
});
