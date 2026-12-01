import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defineInput } from '@vibe-engine/core';
import { actionsFromKeys, isTyping } from '../src/keyboard.ts';

const map = defineInput({
  move: { type: 'axis', keyboard: { negative: ['ArrowLeft', 'KeyA'], positive: ['ArrowRight', 'KeyD'] } },
  jump: { type: 'button', keyboard: ['Space', 'ArrowUp'] },
  walk: { type: 'vector2', keyboard: { up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD' } },
  slot: { type: 'number', keyboard: { Digit1: 0, Digit2: 1 } },
  aim: { type: 'vector2' }, // sem teclado: não aparece
});

test('keys map to actions by type; opposite keys cancel out', () => {
  assert.deepEqual(actionsFromKeys(map, new Set()), { move: 0, jump: false, walk: [0, 0] });
  assert.deepEqual(actionsFromKeys(map, new Set(['KeyD', 'Space', 'KeyW', 'Digit2'])), { move: 1, jump: true, walk: [1, -1], slot: 1 });
  assert.deepEqual(actionsFromKeys(map, new Set(['ArrowLeft', 'ArrowRight'])).move, 0);
});

test('mouse buttons map to buttons; pointerAim is a rounded unit vector', async () => {
  const { actionsFromKeys, pointerAim } = await import('@vibe-engine/web');
  const { defineInput } = await import('@vibe-engine/core');
  const def = defineInput({ fire: { type: 'button', keyboard: ['KeyJ'], mouse: ['left'] }, aim: { type: 'vector2', pointer: { from: 'player' } } });
  assert.deepEqual(actionsFromKeys(def, new Set(['Mouse:left'])), { fire: true });
  assert.deepEqual(actionsFromKeys(def, new Set(['KeyJ'])), { fire: true });
  assert.deepEqual(actionsFromKeys(def, new Set()), { fire: false });
  assert.deepEqual(pointerAim({ x: 0, y: 0 }, { x: 30, y: 40 }), [0.6, 0.8]);
  assert.deepEqual(pointerAim({ x: 5, y: 5 }, { x: 5, y: 5 }), [0, 0]);
});

test('isTyping: keys typed into a text field are not game input', () => {
  assert.equal(isTyping({ tagName: 'INPUT' }), true);
  assert.equal(isTyping({ tagName: 'TEXTAREA' }), true);
  assert.equal(isTyping({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isTyping({ tagName: 'BUTTON' }), false);
  assert.equal(isTyping(null), false);
});
