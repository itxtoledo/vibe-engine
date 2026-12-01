import { defineScene } from '@vibe-engine/core';
import { Camera2D, Label2D, Sprite, Transform2D } from '@vibe-engine/2d';
import { Cell, Game } from '../components/ttt.component.ts';
import { TttRules } from '../systems/rules.system.ts';
import { CELL, MARK, TttView } from '../systems/view.system.ts';
import { Seats } from '../listeners/seats.listener.ts';
import { help, status } from '../ui/hud.ui.ts';

/**
 * A mesma cena roda no host (servidor autoritativo, na aba de quem criou a sala), em cada cliente (que prevê a própria
 * jogada) e nos testes. `Game` é o estado de verdade; o resto (casas, HUD, câmera) é local.
 */
export default defineScene({
  systems: [TttRules, TttView],
  listeners: [Seats],
  setup({ spawn }) {
    spawn('game', [Game()]);
    spawn('origin', [Transform2D({ x: 0, y: 0 })]);
    spawn('camera', [Camera2D({ follow: 'origin' })]);
    for (let i = 0; i < 9; i++) spawn(`cell-${i}`, [Transform2D(), Sprite({ width: CELL - 6, height: CELL - 6, layer: 0 }), Label2D({ text: '', size: MARK, offset: { x: 0, y: MARK * 0.6 } }), Cell({ i })]);
    spawn('hud-status', status());
    spawn('hud-help', help({ text: 'clique numa casa · N: revanche · F3: rede' }));
  },
});
