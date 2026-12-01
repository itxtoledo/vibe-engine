import { defineInput } from '@vibe-engine/core';
import { REMATCH } from './rules/ttt.ts';

export default defineInput({
  // 0 = nada; 1 a 9 = a casa clicada (+1); 10 = revanche. O clique no tabuleiro vira esse valor em `src/main.client.ts`.
  move: { type: 'number', min: 0, max: REMATCH },
  rematch: { type: 'button', keyboard: ['KeyN'] },
});
