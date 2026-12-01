import { defineSystem } from '@vibe-engine/core';
import { Game } from '../components/ttt.component.ts';
import { EMPTY_BOARD, REMATCH, isFull, play, winnerOf, type Mark } from '../rules/ttt.ts';

/**
 * As regras da partida. Roda no host (o servidor) e, para prever, nos clientes: cada jogador só manda o input `move`, e a
 * jogada só vale se for dele, na vez dele e legal. Depois do fim, quem pedir revanche recomeça com as marcas trocadas.
 */
export const TttRules = defineSystem('ttt.rules', {
  stage: 'fixedUpdate',
  update({ world, inputOf }) {
    const game = world.entity('game').write(Game);
    // O que cada um mandou de novo neste tick (o input só conta quando o código muda).
    const fresh = (player: string, side: 'lastX' | 'lastO') => {
      if (!player) return 0;
      const code = inputOf(player).number('move');
      const last = game[side];
      game[side] = code;
      return code !== 0 && code !== last ? code : 0;
    };
    const seats: Array<[Mark, string, number]> = [['X', game.x, fresh(game.x, 'lastX')], ['O', game.o, fresh(game.o, 'lastO')]];

    if (game.status === 'won' || game.status === 'draw') {
      if (seats.some(([, , code]) => code === REMATCH)) {
        const both = game.x && game.o;
        Object.assign(game, { board: EMPTY_BOARD, x: game.o, o: game.x, status: both ? 'playing' : 'waiting', winner: '', lastX: 0, lastO: 0 });
      }
      return;
    }
    if (game.status !== 'playing') return;
    for (const [mark, , code] of seats) {
      if (code < 1 || code > 9) continue;
      const next = play(game.board, code - 1, mark);
      if (!next) continue; // ilegal ou fora da vez: ignorado (o snapshot do host desfaz a previsão do cliente)
      game.board = next;
      const winner = winnerOf(next);
      if (winner) { game.status = 'won'; game.winner = winner; } else if (isFull(next)) game.status = 'draw';
      return; // uma jogada por tick
    }
  },
});
