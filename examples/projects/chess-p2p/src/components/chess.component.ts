import { defineComponent, t } from '@vibe-engine/core';
import { START_FEN } from '../rules/chess.ts';

export const STATUSES = ['waiting', 'playing', 'checkmate', 'stalemate', 'fifty-moves', 'insufficient-material', 'repetition', 'resigned'] as const;

/** A partida inteira (entidade `game`): é o único estado que o servidor decide e a rede replica. */
export const Game = defineComponent('Game', {
  fen: t.string({ default: START_FEN }),
  white: t.string({ doc: 'jogador na rede (p1, p2...) de brancas; vazio = vaga livre' }),
  black: t.string({ doc: 'jogador na rede de pretas; vazio = vaga livre' }),
  status: t.enum(STATUSES, { default: 'waiting' }),
  winner: t.string({ doc: "'w', 'b' ou vazio (empate ou em andamento)" }),
  from: t.int({ default: -1, doc: 'último lance: casa de origem (-1 = nenhum)' }),
  to: t.int({ default: -1 }),
  seen: t.array(t.string(), { doc: 'posições já ocorridas (para a tripla repetição)' }),
  away: t.string({ doc: 'jogador que caiu e ainda pode voltar (tolerância do servidor); vazio = ninguém' }),
  moves: t.int({ min: 0 }),
  lastWhite: t.int({ min: 0, doc: 'último código de lance lido das brancas (só age na mudança)' }),
  lastBlack: t.int({ min: 0 }),
});

/** Seleção e destaques do jogador local: visual, não vai para a rede. */
export const Selection = defineComponent('Selection', {
  from: t.int({ default: -1 }),
}, { net: 'local' });

/** Peça e casa desenhadas, uma por casa do tabuleiro (a view reescreve a cada tick a partir de `Game`). */
export const SquareView = defineComponent('SquareView', { sq: t.int({ min: 0, max: 63 }) }, { net: 'local' });
export const PieceView = defineComponent('PieceView', { sq: t.int({ min: 0, max: 63 }) }, { net: 'local' });
