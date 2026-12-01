import { defineConfig } from '@vibe-engine/core';

/**
 * Multiplayer sem servidor (`net.transport: 'p2p'`, pacote `@vibe-engine/p2p`): quem cria a sala é o servidor e o outro entra
 * por código, link, QR code ou pela lista de salas públicas. `app` é o id do jogo no atyha: longo e aleatório de propósito
 * (separa as suas salas das de qualquer outro programa); quem copiar este exemplo deve gerar o seu.
 */
export default defineConfig({
  name: 'tictactoe-p2p',
  dimension: '2d',
  startScene: 'lobby', // local: entra na sala `ttt` do host (src/rooms/ttt.room.ts)
  input: './src/controls.input.ts',
  render: { width: 480, height: 540, background: '#e9e7e1' },
  physics: false,
  ui: {
    color: '#1a1a1a',
    styles: {
      hud: { size: 20, textAlign: 'center', background: 'rgba(244, 244, 242, 0.85)', padding: '4px 12px' },
    },
  },
  net: { transport: 'p2p', p2p: { app: 'vibe-engine-tictactoe-p2p-49b78ec4fc5ecdf3cb56faa4' } },
});
