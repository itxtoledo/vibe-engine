import { defineInput } from '@vibe-engine/core';
import { MOVE_CODE_MAX } from './rules/chess.ts';

export default defineInput({
  // O lance inteiro (de, para, promoção) vai num número só: ver `encodeMove`. 0 = nenhum. O clique no tabuleiro vira esse valor em `src/ui/board-input.ts`.
  move: { type: 'number', min: 0, max: MOVE_CODE_MAX },
  resign: { type: 'button', keyboard: ['KeyF'] },
  rematch: { type: 'button', keyboard: ['KeyN'] },
});
