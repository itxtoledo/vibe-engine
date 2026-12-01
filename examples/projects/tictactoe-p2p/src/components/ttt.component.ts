import { defineComponent, t } from '@vibe-engine/core';
import { EMPTY_BOARD } from '../rules/ttt.ts';

export const STATUSES = ['waiting', 'playing', 'won', 'draw'] as const;

/** A partida inteira (entidade `game`): é o único estado que o host decide e a rede replica. */
export const Game = defineComponent('Game', {
  board: t.string({ default: EMPTY_BOARD }),
  x: t.string({ doc: 'jogador na rede (p1, p2...) que joga de X; vazio = vaga livre' }),
  o: t.string({ doc: 'jogador na rede que joga de O; vazio = vaga livre' }),
  status: t.enum(STATUSES, { default: 'waiting' }),
  winner: t.string({ doc: "'X', 'O' ou vazio (empate ou em andamento)" }),
  away: t.string({ doc: 'jogador que caiu e ainda pode voltar; vazio = ninguém' }),
  lastX: t.int({ min: 0, doc: 'último código de input lido do X (só age na mudança)' }),
  lastO: t.int({ min: 0 }),
});

/** Uma das 9 casas desenhadas. Visual, local de cada jogador: não vai para a rede. */
export const Cell = defineComponent('Cell', { i: t.int({ min: 0, max: 8 }) }, { net: 'local' });
