import { defineRoom } from '@vibe-engine/net';

/** A partida: duas vagas (X e O). O hub do host abre uma sala `ttt-1`, onde o lobby coloca quem chega. */
export default defineRoom('ttt', { scene: 'ttt', maxPlayers: 2, open: 1, name: 'Jogo da velha' });
