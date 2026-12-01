import { defineScene } from '@vibe-engine/core';
import { Camera2D, Label2D, Sprite, Transform2D } from '@vibe-engine/2d';
import { Game, PieceView, Selection, SquareView } from '../components/chess.component.ts';
import { ChessRules } from '../systems/rules.system.ts';
import { ChessView, PIECE, SQUARE } from '../systems/view.system.ts';
import { Seats } from '../listeners/seats.listener.ts';
import { START_FEN, parseFen, positionKey } from '../rules/chess.ts';
import { help, status } from '../ui/hud.ui.ts';

/**
 * A mesma cena roda no host (servidor autoritativo, na aba de quem criou a sala), em cada cliente (que prevê o
 * próprio lance) e nos testes. `Game` é o estado de verdade; o resto (casas, peças, seleção, HUD, câmera) é local.
 */
export default defineScene({
  systems: [ChessRules, ChessView],
  listeners: [Seats],
  setup({ spawn }) {
    spawn('game', [Game({ seen: [positionKey(parseFen(START_FEN))] })]);
    spawn('selection', [Selection()]);
    spawn('origin', [Transform2D({ x: 0, y: 0 })]);
    spawn('camera', [Camera2D({ follow: 'origin' })]);
    for (let sq = 0; sq < 64; sq++) {
      spawn(`square-${sq}`, [Transform2D(), Sprite({ width: SQUARE, height: SQUARE, layer: 0 }), SquareView({ sq })]);
      spawn(`piece-${sq}`, [Transform2D(), Label2D({ text: '', size: PIECE, offset: { x: 0, y: PIECE * 0.6 } }), PieceView({ sq })]);
    }
    spawn('hud-status', status());
    spawn('hud-help', help({ text: 'clique na peça e na casa · 1-4: promoção · F: desistir · F3: rede' }));
  },
});
