import { defineListener } from '@vibe-engine/core';
import { NetPlayerAway, NetPlayerBack, NetPlayerJoined, NetPlayerLeft } from '@vibe-engine/net';
import { Game } from '../components/chess.component.ts';

/**
 * Quem chega ocupa a primeira vaga livre (o host, que entra primeiro, joga de brancas). Com as duas vagas
 * cheias a partida começa; quem sai libera a vaga (a partida em andamento fica pausada até alguém ocupar).
 * Espectadores além dos dois assentos ficam sem vaga e só veem o tabuleiro.
 */
export const Seats = defineListener('chess.seats', (on) => {
  on(NetPlayerJoined, ({ player }, { world }) => {
    const game = world.entity('game').write(Game);
    if (game.white === player || game.black === player) return;
    if (!game.white) game.white = player; else if (!game.black) game.black = player;
    if (game.white && game.black && game.status === 'waiting') game.status = 'playing';
  });
  // Caiu (fechou a aba, perdeu a rede): a vaga continua dele por alguns segundos; a tela avisa na hora.
  on(NetPlayerAway, ({ player }, { world }) => { world.entity('game').write(Game).away = player; });
  on(NetPlayerBack, (_, { world }) => { world.entity('game').write(Game).away = ''; });
  on(NetPlayerLeft, ({ player }, { world }) => {
    const game = world.entity('game').write(Game);
    game.away = '';
    if (game.white === player) game.white = '';
    if (game.black === player) game.black = '';
    if (game.status === 'playing') game.status = 'waiting';
  });
});
