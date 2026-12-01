import type { Promotion } from '../rules/chess.ts';
import { colorOf, encodeMove, parseFen } from '../rules/chess.ts';
import { Game, Selection } from '../components/chess.component.ts';
import type { World } from '@vibe-engine/core';
import { targetsFrom } from '../systems/view.system.ts';

/**
 * Clique numa casa: seleciona uma peça sua; um segundo clique numa casa de destino manda o lance
 * (`send` recebe o código do input `move`). Devolve o que fez, para testes e agentes.
 */
export function clickSquare(world: World, sq: number, send: (code: number) => void, opts: { promotion?: Promotion } = {}): 'selected' | 'moved' | 'cleared' {
  const g = world.entity('game').read(Game);
  const player = world.localPlayer;
  const mine = g.white === player ? 'w' : g.black === player ? 'b' : null;
  const selection = world.entity('selection').write(Selection);
  const from = selection.from;
  if (from >= 0 && targetsFrom(g.fen, from).includes(sq)) {
    selection.from = -1;
    send(encodeMove(from, sq, opts.promotion));
    return 'moved';
  }
  const position = parseFen(g.fen);
  const piece = position.board[sq]!;
  if (g.status === 'playing' && mine && position.turn === mine && colorOf(piece) === mine && sq !== from) {
    selection.from = sq;
    return 'selected';
  }
  selection.from = -1;
  return 'cleared';
}

