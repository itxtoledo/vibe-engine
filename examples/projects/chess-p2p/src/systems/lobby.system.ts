import { NetJoinRoom } from '@vibe-engine/net';
import { defineSystem } from '@vibe-engine/core';

/**
 * O lobby deste jogo é uma linha: pede a única sala (`chess-1`). Repete a cada segundo: se ela estiver cheia, entra assim
 * que uma vaga abrir (por exemplo, quando quem caiu perde a vaga para quem chegou).
 */
export const LobbyJoin = defineSystem('lobby.join', {
  stage: 'update',
  every: { seconds: 1 },
  update({ emit }) { emit(NetJoinRoom, { room: 'chess-1' }); },
});
