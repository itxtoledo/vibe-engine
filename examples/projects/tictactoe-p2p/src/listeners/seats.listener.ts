import { defineListener } from '@vibe-engine/core';
import { NetPlayerAway, NetPlayerBack, NetPlayerJoined, NetPlayerLeft } from '@vibe-engine/net';
import { Game } from '../components/ttt.component.ts';

/**
 * Quem chega ocupa a primeira vaga livre (o primeiro joga de X). Com as duas vagas cheias a partida começa; quem sai libera
 * a vaga (a partida em andamento fica pausada até alguém ocupar). `away`: quem caiu e ainda pode voltar, para o HUD avisar.
 */
export const Seats = defineListener('ttt.seats', (on) => {
  on(NetPlayerJoined, ({ player }, { world }) => {
    const game = world.entity('game').write(Game);
    if (game.x === player || game.o === player) return;
    if (!game.x) game.x = player; else if (!game.o) game.o = player;
    if (game.x && game.o && game.status === 'waiting') game.status = 'playing';
  });
  on(NetPlayerAway, ({ player }, { world }) => { world.entity('game').write(Game).away = player; });
  on(NetPlayerBack, (_, { world }) => { world.entity('game').write(Game).away = ''; });
  on(NetPlayerLeft, ({ player }, { world }) => {
    const game = world.entity('game').write(Game);
    game.away = '';
    if (game.x === player) game.x = '';
    if (game.o === player) game.o = '';
    if (game.status === 'playing') game.status = 'waiting';
  });
});
