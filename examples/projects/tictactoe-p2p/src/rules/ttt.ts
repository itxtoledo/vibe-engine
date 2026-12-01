/**
 * Regras do jogo da velha: TypeScript puro, sem estado e sem engine (roda igual no host, no cliente que prevê e nos testes).
 * O tabuleiro é um texto de 9 caracteres (`X`, `O` ou espaço), linha a linha: a casa 0 é o canto superior esquerdo.
 */
export type Mark = 'X' | 'O';

export const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]] as const;
export const EMPTY_BOARD = ' '.repeat(9);

/** A linha completa por um jogador, ou null. */
export function winningLine(board: string): readonly number[] | null {
  return LINES.find(([a, b, c]) => board[a] !== ' ' && board[a] === board[b] && board[b] === board[c]) ?? null;
}

export function winnerOf(board: string): Mark | null {
  const line = winningLine(board);
  return line ? (board[line[0]!] as Mark) : null;
}

export const isFull = (board: string) => !board.includes(' ');

/** De quem é a vez: o X começa. */
export function turnOf(board: string): Mark {
  const x = [...board].filter((c) => c === 'X').length;
  const o = [...board].filter((c) => c === 'O').length;
  return x <= o ? 'X' : 'O';
}

/** O tabuleiro depois da jogada, ou null se ela for ilegal (casa fora do tabuleiro ou ocupada, vez do outro, jogo acabado). */
export function play(board: string, cell: number, mark: Mark): string | null {
  if (!Number.isInteger(cell) || cell < 0 || cell > 8 || board[cell] !== ' ') return null;
  if (turnOf(board) !== mark || winnerOf(board) || isFull(board)) return null;
  return board.slice(0, cell) + mark + board.slice(cell + 1);
}

/** O input `move` é um número: 0 = nada, 1 a 9 = a casa clicada (+1), 10 = pedir revanche. */
export const REMATCH = 10;
export const encodeCell = (cell: number) => cell + 1;
