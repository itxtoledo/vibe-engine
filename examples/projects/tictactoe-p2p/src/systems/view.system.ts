import { UiText, defineSystem, type World } from '@vibe-engine/core';
import { Label2D, Sprite, Transform2D } from '@vibe-engine/2d';
import { Cell, Game } from '../components/ttt.component.ts';
import { turnOf, winningLine, type Mark } from '../rules/ttt.ts';

export const CELL = 140;
/** Tamanho da marca. O `Label2D` ancora o texto pela base (feito para nomes acima da cabeça), com a caixa de 1,2 × o tamanho: para centrar na casa o deslocamento é +0,6 × o tamanho. */
export const MARK = 96;
const LIGHT = '#d9d5c7';
const DARK = '#a9a493';
const WIN = '#b6c7ab';

/** Centro da casa `i` no mundo (a câmera fica na origem, zoom 1). */
export const cellCenter = (i: number) => ({ x: ((i % 3) - 1) * CELL, y: (Math.floor(i / 3) - 1) * CELL });

/** A casa sob o ponto (coordenadas do mundo), ou -1. */
export function cellAt(x: number, y: number): number {
  const col = Math.floor(x / CELL + 1.5);
  const row = Math.floor(y / CELL + 1.5);
  return col < 0 || col > 2 || row < 0 || row > 2 ? -1 : row * 3 + col;
}

/** A marca de quem joga neste processo, ou null (espectador). */
export function myMark(world: World, localPlayer: string): Mark | null {
  const g = world.entity('game').read(Game);
  return g.x === localPlayer ? 'X' : g.o === localPlayer ? 'O' : null;
}

/** Frase do estado da partida para o jogador local. */
export function describe(world: World, localPlayer: string): string {
  const g = world.entity('game').read(Game);
  const me = myMark(world, localPlayer);
  if (g.away && g.away !== localPlayer) return 'o oponente desconectou · esperando ele voltar...';
  if (g.status === 'waiting') return 'aguardando o outro jogador...';
  if (g.status === 'playing') return `${me ? `você joga de ${me}` : 'espectador'} · ${me === turnOf(g.board) ? 'sua vez' : `vez do ${turnOf(g.board)}`}`;
  const result = g.status === 'draw' ? 'empate' : g.winner === me ? 'você venceu' : me ? 'você perdeu' : `${g.winner} venceu`;
  return `${result} · clique no tabuleiro ou N: revanche`;
}

/** Desenha a partida: lê `Game` e reescreve as 9 casas e o HUD. Só visual: as entidades são locais, o host não as vê. */
export const TttView = defineSystem('ttt.view', {
  stage: 'update',
  update({ world, localPlayer }) {
    const g = world.entity('game').read(Game);
    const line = new Set(g.status === 'won' ? winningLine(g.board) ?? [] : []);
    for (const e of world.query(Cell)) {
      const i = e.read(Cell).i;
      const at = cellCenter(i);
      const t = e.read(Transform2D);
      if (t.x !== at.x || t.y !== at.y) Object.assign(e.write(Transform2D), at);
      const color = line.has(i) ? WIN : (i + Math.floor(i / 3)) % 2 === 0 ? DARK : LIGHT;
      if (e.read(Sprite).color !== color) e.write(Sprite).color = color;
      const text = g.board[i]!.trim();
      const ink = text === 'X' ? '#1a1a1a' : '#fbfaf6';
      const label = e.read(Label2D);
      if (label.text !== text || label.color !== ink) Object.assign(e.write(Label2D), { text, color: ink });
    }
    const hud = world.entity('hud-status').read(UiText);
    const text = describe(world, localPlayer);
    if (hud.text !== text) world.entity('hud-status').write(UiText).text = text;
  },
});
