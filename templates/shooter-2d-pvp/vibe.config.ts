import { defineConfig } from '@vibe-engine/core';

export default defineConfig({
  name: 'shooter-2d-pvp',
  dimension: '2d',
  startScene: 'lobby', // no browser; o servidor roda as salas (src/rooms/*.room.ts)
  input: './src/controls.input.ts',
  render: { width: 960, height: 540, background: '#cfe9f6', scale: 'integer' },
  physics: { gravity: [0, 900] },
  audio: { volumes: { sfx: 0.8 } }, // sem música de fundo: uma faixa entra com `music:` na cena (assets/audio/*.wav|ogg|mp3)
  // Tema da UI: skins 9-slice em pixel art (assets/ui/*.png + .meta.json com "slice") e estilos nomeados.
  // Botões e textos usam `button` e `text` sozinhos; o resto entra com UiStyle({ use: 'panel' }).
  ui: {
    font: 'fonts/kenney-pixel', // Kenney Fonts (CC0), assets/fonts/
    color: '#1a1a1a',
    styles: {
      text: { size: 20 },
      button: {
        skin: 'ui/button', skinScale: 3, size: 22, uppercase: true, letterSpacing: 1, padding: '0 10px 2px', minWidth: 240, transition: 60,
        hover: { skin: 'ui/button-hover' },
        focused: { skin: 'ui/button-focus', color: '#f4f4f2' },
        pressed: { skin: 'ui/button-pressed', padding: '4px 10px 0' },
        disabled: { opacity: 0.45 },
      },
      input: { size: 22, padding: '2px 10px 4px', background: '#f4f4f2', border: '3px solid #1a1a1a', focused: { shadow: 'inset 0 0 0 2px #1a1a1a' } },
      panel: { skin: 'ui/panel', skinScale: 3, padding: '6px 10px', enter: 'pop' },
      title: { textAlign: 'center', size: 48, uppercase: true, letterSpacing: 2 },
      muted: { textAlign: 'center', size: 18, color: '#5a5a5a' },
      hud: { size: 22 },
      // HUD da partida: pequeno, no canto, sem moldura pesada (o jogo é escalado para a janela).
      mini: { background: 'rgba(244, 244, 242, 0.72)', padding: '3px 7px', textAlign: 'right' },
      small: { size: 16, textAlign: 'right' },
      faint: { color: '#4a4a4a' },
      banner: { skin: 'ui/panel', skinScale: 3, padding: '8px 18px', size: 40, uppercase: true, letterSpacing: 2, enter: 'pop' },
    },
  },
  // Multiplayer: `vibe dev` sobe o servidor autoritativo junto; cada aba do browser é um jogador.
  net: { port: 8787, lagCompensation: { mode: 'rewind' } },
});
