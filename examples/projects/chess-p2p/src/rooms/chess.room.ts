import { defineRoom } from '@vibe-engine/net';

/** A partida: duas vagas (brancas e pretas). O hub do host abre uma sala `chess-1`, onde o lobby coloca quem chega. */
export default defineRoom('chess', { scene: 'chess', maxPlayers: 2, open: 1, name: 'Xadrez' });
