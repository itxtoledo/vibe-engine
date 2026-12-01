import type { World } from '@vibe-engine/core';
import { Game } from '../components/ttt.component.ts';
import { REMATCH, encodeCell, turnOf } from '../rules/ttt.ts';
import { myMark } from '../systems/view.system.ts';

/**
 * Clique numa casa: com a partida em andamento e a vez dele, manda a jogada (`send` recebe o valor do input `move`); depois
 * do fim, qualquer clique pede a revanche. Devolve o que fez, para testes e agentes.
 */
export function clickCell(world: World, cell: number, send: (code: number) => void): 'played' | 'rematch' | 'ignored' {
  const g = world.entity('game').read(Game);
  const me = myMark(world, world.localPlayer);
  if (!me) return 'ignored';
  if (g.status === 'won' || g.status === 'draw') { send(REMATCH); return 'rematch'; }
  if (g.status !== 'playing' || turnOf(g.board) !== me || g.board[cell] !== ' ') return 'ignored';
  send(encodeCell(cell));
  return 'played';
}
