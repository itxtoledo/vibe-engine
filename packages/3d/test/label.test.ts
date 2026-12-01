/** Label3D: o texto acima da entidade é estado (o renderer só lê). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World } from '@vibe-engine/core';
import { Label3D, Transform3D } from '@vibe-engine/3d';

test('Label3D: text and offset (meters) are component state; defaults sit 2 m above', () => {
  const w = new World();
  w.spawn('hero', [Transform3D(), Label3D({ text: 'Sergio' })]);
  assert.deepEqual(w.entity('hero').read(Label3D).offset, { x: 0, y: 2, z: 0 });
  w.entity('hero').write(Label3D).text = 'Ana';
  w.step(1);
  assert.equal((w.observe({ entityIds: ['hero'] }).entities.hero!.Label3D as { text: string }).text, 'Ana');
});
