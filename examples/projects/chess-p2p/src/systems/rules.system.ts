import { defineSystem } from '@vibe-engine/core';
import { Game } from '../components/chess.component.ts';
import { START_FEN, applyMove, decodeMove, findMove, parseFen, positionKey, statusOf, toFen, type Color } from '../rules/chess.ts';

/**
 * As regras da partida. Roda no servidor (o host) e, para prever, nos clientes: cada jogador só manda
 * input (`move`, `resign`, `rematch`) e o lance só vale se for dele, na vez dele e legal.
 */
export const ChessRules = defineSystem('chess.rules', {
  stage: 'fixedUpdate',
  update({ world, inputOf }) {
    const game = world.entity('game').write(Game);
    const seats: Array<[Color, string]> = [['w', game.white], ['b', game.black]];

    // Revanche: quem pedir recomeça com as cores trocadas, depois do fim da partida.
    for (const [, player] of seats) {
      if (player && inputOf(player).pressed('rematch') && !['waiting', 'playing'].includes(game.status)) {
        Object.assign(game, { fen: START_FEN, white: game.black, black: game.white, status: game.white && game.black ? 'playing' : 'waiting', winner: '', from: -1, to: -1, seen: [positionKey(parseFen(START_FEN))], moves: 0, lastWhite: 0, lastBlack: 0 });
        return;
      }
    }
    if (game.status !== 'playing') return;

    for (const [color, player] of seats) {
      if (!player) continue;
      const input = inputOf(player);
      if (input.pressed('resign')) {
        game.status = 'resigned';
        game.winner = color === 'w' ? 'b' : 'w';
        return;
      }
      const code = input.number('move');
      const last = color === 'w' ? game.lastWhite : game.lastBlack;
      if (color === 'w') game.lastWhite = code; else game.lastBlack = code;
      if (code === 0 || code === last) continue; // só age quando o código muda (o cliente zera entre dois lances)
      const position = parseFen(game.fen);
      if (position.turn !== color) continue; // fora da vez: ignorado (o servidor é a autoridade)
      const wanted = decodeMove(code);
      const move = wanted && findMove(position, wanted.from, wanted.to, wanted.promo);
      if (!move) continue; // ilegal: ignorado, o snapshot do servidor desfaz a previsão do cliente
      const next = applyMove(position, move);
      game.fen = toFen(next);
      game.from = move.from;
      game.to = move.to;
      game.moves++;
      game.seen = [...game.seen, positionKey(next)];
      game.status = statusOf(next, game.seen);
      if (game.status === 'checkmate') game.winner = color;
      return; // um lance por tick
    }
  },
});
