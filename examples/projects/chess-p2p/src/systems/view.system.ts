import { UiText, defineSystem, type World } from '@vibe-engine/core';
import { Label2D, Sprite, Transform2D } from '@vibe-engine/2d';
import { Game, PieceView, Selection, SquareView } from '../components/chess.component.ts';
import { file, inCheck, kingSquare, legalMoves, parseFen, rank, type Color } from '../rules/chess.ts';

export const SQUARE = 72;
/** Tamanho da peça. O `Label2D` ancora o texto pela base (feito para nomes acima da cabeça), com a caixa de 1,2 × o tamanho: para centrar na casa o deslocamento é +0,6 × o tamanho. */
export const PIECE = 58;
const GLYPH: Record<string, string> = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const LIGHT = '#d9d5c7';
const DARK = '#a9a493';

/** Cor de quem joga neste processo: brancas embaixo, a não ser que você seja as pretas. Espectador vê como as brancas. */
export function viewColor(world: World, localPlayer: string): Color {
  return world.entity('game').read(Game).black === localPlayer ? 'b' : 'w';
}

/** Centro da casa na tela (e no mundo: a câmera fica na origem, zoom 1). */
export function squareCenter(sq: number, view: Color): { x: number; y: number } {
  const col = view === 'w' ? file(sq) : 7 - file(sq);
  const row = view === 'w' ? 7 - rank(sq) : rank(sq);
  return { x: (col - 3.5) * SQUARE, y: (row - 3.5) * SQUARE };
}

/** Casa sob o ponto (coordenadas do mundo), ou -1. */
export function squareAt(x: number, y: number, view: Color): number {
  const col = Math.floor(x / SQUARE + 4);
  const row = Math.floor(y / SQUARE + 4);
  if (col < 0 || col > 7 || row < 0 || row > 7) return -1;
  return view === 'w' ? (7 - row) * 8 + col : row * 8 + (7 - col);
}

const NAME = { w: 'brancas', b: 'pretas' } as const;
const WHY: Record<string, string> = { checkmate: 'xeque-mate', resigned: 'desistência', stalemate: 'empate por afogamento', 'fifty-moves': 'empate pela regra dos 50 lances', 'insufficient-material': 'empate por material insuficiente', repetition: 'empate por repetição' };

/** Frase do estado da partida para o jogador local. */
export function describe(world: World, localPlayer: string): string {
  const g = world.entity('game').read(Game);
  const me: Color | null = g.white === localPlayer ? 'w' : g.black === localPlayer ? 'b' : null;
  const position = parseFen(g.fen);
  if (g.away && g.away !== localPlayer) return 'o oponente desconectou · esperando ele voltar...';
  if (g.status === 'waiting') return g.moves > 0 ? 'o oponente saiu · aguardando outro jogador...' : 'aguardando o outro jogador...';
  if (g.status === 'playing') return `${me ? `você joga de ${NAME[me]}` : 'espectador'} · ${me === position.turn ? 'sua vez' : `vez das ${NAME[position.turn]}`}${inCheck(position) ? ' · xeque!' : ''}`;
  const result = g.winner ? (g.winner === me ? 'você venceu' : me ? 'você perdeu' : `${NAME[g.winner as Color]} vencem`) : '';
  return `${[result, WHY[g.status]].filter(Boolean).join(' · ')} · N: revanche`;
}

/** Casas para onde a peça em `from` pode ir. */
export function targetsFrom(fen: string, from: number): number[] {
  return legalMoves(parseFen(fen)).filter((m) => m.from === from).map((m) => m.to);
}

/**
 * Desenha a partida: lê `Game` (e a `Selection` local) e reescreve as 64 casas e peças. Só visual: as entidades
 * de view são locais, então o servidor e a rede não as veem. Seguro rodar em todo tick: só grava o que mudou.
 */
export const ChessView = defineSystem('chess.view', {
  stage: 'update',
  update({ world, localPlayer }) {
    const g = world.entity('game').read(Game);
    const position = parseFen(g.fen);
    const view = viewColor(world, localPlayer);
    const selected = world.entity('selection').read(Selection).from;
    const targets = new Set(selected >= 0 && g.status === 'playing' ? targetsFrom(g.fen, selected) : []);
    const checked = g.status !== 'waiting' && inCheck(position) ? kingSquare(position, position.turn) : -1;

    for (const e of world.query(SquareView)) {
      const sq = e.read(SquareView).sq;
      const at = squareCenter(sq, view);
      const t = e.read(Transform2D);
      if (t.x !== at.x || t.y !== at.y) Object.assign(e.write(Transform2D), at);
      const color = sq === checked ? '#d49a92' : sq === selected ? '#8fa6b8' : targets.has(sq) ? '#b6c7ab' : sq === g.from || sq === g.to ? '#cdc88f' : (file(sq) + rank(sq)) % 2 === 0 ? DARK : LIGHT;
      if (e.read(Sprite).color !== color) e.write(Sprite).color = color;
    }
    for (const e of world.query(PieceView)) {
      const sq = e.read(PieceView).sq;
      const piece = position.board[sq]!;
      const at = squareCenter(sq, view);
      const t = e.read(Transform2D);
      if (t.x !== at.x || t.y !== at.y) Object.assign(e.write(Transform2D), at);
      const text = piece ? GLYPH[piece.toLowerCase()]! : '';
      const color = piece && piece === piece.toUpperCase() ? '#fbfaf6' : '#1a1a1a';
      const label = e.read(Label2D);
      if (label.text !== text || label.color !== color) Object.assign(e.write(Label2D), { text, color });
    }
    const line = describe(world, localPlayer);
    if (world.entity('hud-status').read(UiText).text !== line) world.entity('hud-status').write(UiText).text = line;
  },
});
