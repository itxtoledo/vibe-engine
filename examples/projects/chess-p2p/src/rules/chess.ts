/**
 * Regras do xadrez: TypeScript puro, sem estado e sem engine (por isso roda igual no host, no cliente
 * que prevê e nos testes). Casas são índices 0..63: `rank * 8 + file`, com a casa 0 em a1 e a 63 em h8.
 * Peças no estilo FEN: maiúscula = branca, minúscula = preta, '' = vazia.
 */
export type Color = 'w' | 'b';
export type Promotion = 'q' | 'r' | 'b' | 'n';

export interface Position {
  board: string[];
  turn: Color;
  /** Direitos de roque restantes, ex.: 'KQkq', ou '-'. */
  castling: string;
  /** Casa de en passant ou -1. */
  ep: number;
  /** Meios-lances desde a última captura ou lance de peão (regra dos 50 lances = 100). */
  half: number;
  full: number;
}

export interface Move {
  from: number;
  to: number;
  promo?: Promotion;
}

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const file = (sq: number) => sq & 7;
export const rank = (sq: number) => sq >> 3;
export const squareName = (sq: number) => `${'abcdefgh'[file(sq)]}${rank(sq) + 1}`;
export const parseSquare = (name: string) => {
  const f = 'abcdefgh'.indexOf(name[0] ?? '');
  const r = Number(name[1]) - 1;
  return f < 0 || !(r >= 0 && r < 8) ? -1 : r * 8 + f;
};
export const colorOf = (piece: string): Color | null => (piece === '' ? null : piece === piece.toUpperCase() ? 'w' : 'b');
export const moveToString = (m: Move) => `${squareName(m.from)}${squareName(m.to)}${m.promo ?? ''}`;

export function parseFen(fen: string): Position {
  const [placement, turn, castling, ep, half, full] = fen.trim().split(/\s+/);
  const rows = (placement ?? '').split('/');
  if (rows.length !== 8) throw new Error(`fen: expected 8 ranks, got ${rows.length}`);
  const board = new Array<string>(64).fill('');
  rows.forEach((row, i) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) f += Number(ch);
      else if (/[pnbrqkPNBRQK]/.test(ch) && f < 8) board[(7 - i) * 8 + f++] = ch;
      else throw new Error(`fen: bad character '${ch}'`);
    }
    if (f !== 8) throw new Error(`fen: rank ${8 - i} does not have 8 files`);
  });
  if (turn !== 'w' && turn !== 'b') throw new Error('fen: turn must be w or b');
  return { board, turn, castling: castling ?? '-', ep: ep && ep !== '-' ? parseSquare(ep) : -1, half: Number(half ?? 0), full: Number(full ?? 1) };
}

export function toFen(p: Position): string {
  const rows: string[] = [];
  for (let r = 7; r >= 0; r--) {
    let row = '';
    let empty = 0;
    for (let f = 0; f < 8; f++) {
      const piece = p.board[r * 8 + f]!;
      if (piece === '') empty++;
      else { row += (empty ? String(empty) : '') + piece; empty = 0; }
    }
    rows.push(row + (empty ? String(empty) : ''));
  }
  return `${rows.join('/')} ${p.turn} ${p.castling || '-'} ${p.ep < 0 ? '-' : squareName(p.ep)} ${p.half} ${p.full}`;
}

/** A parte do FEN que conta para repetição de posição (sem os contadores de lances). */
export const positionKey = (p: Position) => toFen(p).split(' ').slice(0, 4).join(' ');

const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]] as const;
const KING = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]] as const;
const ROOK_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
const BISHOP_DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const;

/** A casa `sq` é atacada por alguma peça de `by`? */
export function attacked(p: Position, sq: number, by: Color): boolean {
  const f = file(sq);
  const r = rank(sq);
  const at = (df: number, dr: number) => {
    const nf = f + df;
    const nr = r + dr;
    return nf < 0 || nf > 7 || nr < 0 || nr > 7 ? '' : p.board[nr * 8 + nf]!;
  };
  const mine = (piece: string, kind: string) => piece !== '' && colorOf(piece) === by && piece.toLowerCase() === kind;
  const pawnDir = by === 'w' ? -1 : 1; // um peão branco em (f±1, r-1) ataca (f, r)
  if (mine(at(-1, pawnDir), 'p') || mine(at(1, pawnDir), 'p')) return true;
  for (const [df, dr] of KNIGHT) if (mine(at(df, dr), 'n')) return true;
  for (const [df, dr] of KING) if (mine(at(df, dr), 'k')) return true;
  const ray = (dirs: ReadonlyArray<readonly [number, number]>, kinds: string) => {
    for (const [df, dr] of dirs) {
      for (let k = 1; k < 8; k++) {
        const piece = at(df * k, dr * k);
        if (piece === '') {
          if (f + df * k < 0 || f + df * k > 7 || r + dr * k < 0 || r + dr * k > 7) break;
          continue;
        }
        if (colorOf(piece) === by && kinds.includes(piece.toLowerCase())) return true;
        break;
      }
    }
    return false;
  };
  return ray(ROOK_DIRS, 'rq') || ray(BISHOP_DIRS, 'bq');
}

export function kingSquare(p: Position, color: Color): number {
  return p.board.indexOf(color === 'w' ? 'K' : 'k');
}

export const inCheck = (p: Position, color: Color = p.turn) => {
  const k = kingSquare(p, color);
  return k >= 0 && attacked(p, k, color === 'w' ? 'b' : 'w');
};

function pseudoMoves(p: Position): Move[] {
  const out: Move[] = [];
  const us = p.turn;
  const them: Color = us === 'w' ? 'b' : 'w';
  for (let from = 0; from < 64; from++) {
    const piece = p.board[from]!;
    if (piece === '' || colorOf(piece) !== us) continue;
    const kind = piece.toLowerCase();
    const f = file(from);
    const r = rank(from);
    const add = (to: number) => {
      if (kind === 'p' && (rank(to) === 7 || rank(to) === 0)) for (const promo of ['q', 'r', 'b', 'n'] as const) out.push({ from, to, promo });
      else out.push({ from, to });
    };
    if (kind === 'p') {
      const dir = us === 'w' ? 1 : -1;
      const startRank = us === 'w' ? 1 : 6;
      const one = from + dir * 8;
      if (p.board[one] === '') {
        add(one);
        if (r === startRank && p.board[one + dir * 8] === '') add(one + dir * 8);
      }
      for (const df of [-1, 1]) {
        if (f + df < 0 || f + df > 7) continue;
        const to = one + df;
        if (colorOf(p.board[to]!) === them || to === p.ep) add(to);
      }
    } else if (kind === 'n' || kind === 'k') {
      for (const [df, dr] of kind === 'n' ? KNIGHT : KING) {
        const nf = f + df;
        const nr = r + dr;
        if (nf < 0 || nf > 7 || nr < 0 || nr > 7) continue;
        const to = nr * 8 + nf;
        if (colorOf(p.board[to]!) !== us) add(to);
      }
      if (kind === 'k') castles(p, from, out);
    } else {
      const dirs = kind === 'r' ? ROOK_DIRS : kind === 'b' ? BISHOP_DIRS : [...ROOK_DIRS, ...BISHOP_DIRS];
      for (const [df, dr] of dirs) {
        for (let k = 1; k < 8; k++) {
          const nf = f + df * k;
          const nr = r + dr * k;
          if (nf < 0 || nf > 7 || nr < 0 || nr > 7) break;
          const to = nr * 8 + nf;
          const target = colorOf(p.board[to]!);
          if (target === us) break;
          add(to);
          if (target === them) break;
        }
      }
    }
  }
  return out;
}

function castles(p: Position, from: number, out: Move[]) {
  const us = p.turn;
  const them: Color = us === 'w' ? 'b' : 'w';
  const home = us === 'w' ? 4 : 60;
  if (from !== home || attacked(p, home, them)) return;
  const [kingside, queenside] = us === 'w' ? ['K', 'Q'] : ['k', 'q'];
  const rook = us === 'w' ? 'R' : 'r';
  if (p.castling.includes(kingside!) && p.board[home + 3] === rook && p.board[home + 1] === '' && p.board[home + 2] === '' && !attacked(p, home + 1, them) && !attacked(p, home + 2, them)) out.push({ from, to: home + 2 });
  if (p.castling.includes(queenside!) && p.board[home - 4] === rook && p.board[home - 1] === '' && p.board[home - 2] === '' && p.board[home - 3] === '' && !attacked(p, home - 1, them) && !attacked(p, home - 2, them)) out.push({ from, to: home - 2 });
}

/** Aplica o lance sem conferir legalidade. */
export function applyMove(p: Position, m: Move): Position {
  const board = [...p.board];
  const piece = board[m.from]!;
  const kind = piece.toLowerCase();
  const captured = board[m.to]!;
  board[m.from] = '';
  board[m.to] = m.promo ? (p.turn === 'w' ? m.promo.toUpperCase() : m.promo) : piece;
  if (kind === 'p' && m.to === p.ep && captured === '' && file(m.from) !== file(m.to)) board[m.to + (p.turn === 'w' ? -8 : 8)] = ''; // en passant
  if (kind === 'k' && Math.abs(m.to - m.from) === 2) { // roque: a torre pula o rei
    const kingside = m.to > m.from;
    board[kingside ? m.from + 1 : m.from - 1] = board[kingside ? m.from + 3 : m.from - 4]!;
    board[kingside ? m.from + 3 : m.from - 4] = '';
  }
  let castling = p.castling === '-' ? '' : p.castling;
  const drop = (c: string) => { castling = castling.replace(c, ''); };
  if (kind === 'k') for (const c of p.turn === 'w' ? ['K', 'Q'] : ['k', 'q']) drop(c);
  for (const sq of [m.from, m.to]) {
    if (sq === 0) drop('Q'); else if (sq === 7) drop('K'); else if (sq === 56) drop('q'); else if (sq === 63) drop('k');
  }
  const doublePush = kind === 'p' && Math.abs(m.to - m.from) === 16;
  return {
    board,
    turn: p.turn === 'w' ? 'b' : 'w',
    castling: castling || '-',
    ep: doublePush ? (m.from + m.to) / 2 : -1,
    half: kind === 'p' || captured !== '' ? 0 : p.half + 1,
    full: p.turn === 'b' ? p.full + 1 : p.full,
  };
}

export function legalMoves(p: Position): Move[] {
  return pseudoMoves(p).filter((m) => !inCheck(applyMove(p, m), p.turn));
}

/** O lance pedido (de, para, promoção) se for legal; senão null. Peão que chega ao fim sem `promo` vira dama. */
export function findMove(p: Position, from: number, to: number, promo?: Promotion): Move | null {
  const all = legalMoves(p).filter((m) => m.from === from && m.to === to);
  if (all.length === 0) return null;
  if (!all[0]!.promo) return all[0]!;
  return all.find((m) => m.promo === (promo ?? 'q')) ?? null;
}

/** Não dá xeque-mate: rei sozinho, rei + peça menor, ou bispos todos na mesma cor. */
export function insufficientMaterial(p: Position): boolean {
  const rest = p.board.filter((x) => x !== '' && x.toLowerCase() !== 'k');
  if (rest.length === 0) return true;
  if (rest.length === 1) return 'bn'.includes(rest[0]!.toLowerCase());
  if (rest.every((x) => x.toLowerCase() === 'b')) {
    const shades = new Set(p.board.flatMap((x, sq) => (x.toLowerCase() === 'b' ? [(file(sq) + rank(sq)) % 2] : [])));
    return shades.size === 1;
  }
  return false;
}

export type Status = 'playing' | 'checkmate' | 'stalemate' | 'fifty-moves' | 'insufficient-material' | 'repetition';

/** `seen`: chaves (`positionKey`) das posições já ocorridas, incluindo a atual. */
export function statusOf(p: Position, seen: readonly string[] = []): Status {
  if (legalMoves(p).length === 0) return inCheck(p) ? 'checkmate' : 'stalemate';
  if (insufficientMaterial(p)) return 'insufficient-material';
  if (p.half >= 100) return 'fifty-moves';
  const key = positionKey(p);
  if (seen.filter((k) => k === key).length >= 3) return 'repetition';
  return 'playing';
}

/** Conta nós de lances legais até a profundidade (teste de corretude). */
export function perft(p: Position, depth: number): number {
  if (depth === 0) return 1;
  const moves = legalMoves(p);
  if (depth === 1) return moves.length;
  return moves.reduce((n, m) => n + perft(applyMove(p, m), depth - 1), 0);
}

/** Lance → código para o input `move` (número): 1 + de + 64 × para + 4096 × promoção. */
const PROMOS: Promotion[] = ['q', 'r', 'b', 'n'];
export const MOVE_CODE_MAX = 1 + 63 + 64 * 63 + 4096 * 3;
export const encodeMove = (from: number, to: number, promo: Promotion = 'q') => 1 + from + 64 * to + 4096 * PROMOS.indexOf(promo);
export function decodeMove(code: number): { from: number; to: number; promo: Promotion } | null {
  if (!Number.isInteger(code) || code < 1 || code > MOVE_CODE_MAX) return null;
  const n = code - 1;
  return { from: n & 63, to: (n >> 6) & 63, promo: PROMOS[n >> 12]! };
}
