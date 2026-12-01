/** Regras e a partida pela rede emulada (servidor + 2 clientes, sem browser). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openScene } from '@vibe-engine/cli';
import type { World } from '@vibe-engine/core';
import { createClock, createLoopback, createNetClient, createNetServer, type NetClient } from '@vibe-engine/net';
import { Game } from '../src/components/ttt.component.ts';
import { clickCell } from '../src/ui/board-input.ts';
import { EMPTY_BOARD, encodeCell, isFull, play, turnOf, winnerOf, winningLine } from '../src/rules/ttt.ts';
import { cellAt, cellCenter } from '../src/systems/view.system.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

test('regras: o X começa, cada um joga na sua vez, casa ocupada e fora do tabuleiro são recusadas', () => {
  assert.equal(turnOf(EMPTY_BOARD), 'X');
  assert.equal(play(EMPTY_BOARD, 4, 'O'), null, 'não é a vez do O');
  const b = play(EMPTY_BOARD, 4, 'X')!;
  assert.equal(b, '    X    ');
  assert.equal(turnOf(b), 'O');
  assert.equal(play(b, 4, 'O'), null, 'casa ocupada');
  assert.equal(play(b, 9, 'O'), null, 'fora do tabuleiro');
  assert.equal(play(b, 1.5, 'O'), null);
});

test('regras: as 8 linhas dão vitória, o tabuleiro cheio sem linha é empate, e depois do fim não se joga', () => {
  for (const [a, b, c] of [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]]) {
    const board = [...EMPTY_BOARD];
    for (const i of [a!, b!, c!]) board[i] = 'O';
    assert.equal(winnerOf(board.join('')), 'O');
    assert.deepEqual(winningLine(board.join('')), [a, b, c]);
  }
  const draw = 'XOXXOOOXX';
  assert.equal(winnerOf(draw), null);
  assert.equal(isFull(draw), true);
  assert.equal(play('XXX OO   ', 5, 'O'), null, 'o X já ganhou');
});

test('casas: da coordenada do mundo para a casa e de volta', () => {
  for (let i = 0; i < 9; i++) { const c = cellCenter(i); assert.equal(cellAt(c.x, c.y), i); }
  assert.equal(cellAt(-300, 0), -1);
  assert.equal(cellAt(0, 300), -1);
});

/** Servidor + dois clientes (p1 = X, p2 = O) numa rede com 100 ms de ida e volta. */
async function match() {
  const clock = createClock();
  const sw = await openScene(root, { scene: 'ttt' });
  const server = createNetServer(sw, { maxPlayers: 2, lagCompensation: false });
  const clients: Array<{ world: World; client: NetClient; net: ReturnType<typeof createLoopback> }> = [];
  for (const seed of [1, 2]) {
    const net = createLoopback(clock, { latencyMs: 50, jitterMs: 8, seed });
    server.connect(net.server);
    const world = await openScene(root, { scene: 'ttt' });
    clients.push({ world, client: createNetClient(world, net.client), net });
  }
  const run = (ticks: number) => { for (let i = 0; i < ticks; i++) { clock.advance(1000 / 60); server.tick(); for (const c of clients) if (!c.net.client.closed) c.client.tick(); } };
  /** Uma jogada como o jogo faz: o valor vale por um instante e volta a zero. */
  const move = (who: 0 | 1, code: number) => { clients[who]!.client.input.set('move', code); run(8); clients[who]!.client.input.set('move', 0); run(8); };
  const hud = (who: 0 | 1) => String((clients[who]!.world.observe({ entityIds: ['hud-status'] }).entities['hud-status']!.UiText as { text: string }).text);
  return { sw, server, clients, run, move, hud, game: () => sw.entity('game').read(Game) };
}

test('dois jogadores: o primeiro joga de X, a partida começa só com os dois e cada um vê a sua vez', async () => {
  const m = await match();
  m.run(30);
  assert.equal(m.game().x, 'p1');
  assert.equal(m.game().o, 'p2');
  assert.equal(m.game().status, 'playing');
  assert.match(m.hud(0), /você joga de X · sua vez/);
  assert.match(m.hud(1), /você joga de O · vez do X/);
});

test('o servidor decide: jogada fora da vez, em casa ocupada ou inválida é ignorada; a válida chega nos dois lados', async () => {
  const m = await match();
  m.run(30);
  m.move(1, encodeCell(0)); // O joga antes da hora
  assert.equal(m.game().board, EMPTY_BOARD);
  m.move(0, encodeCell(4));
  m.move(1, encodeCell(4)); // casa ocupada
  m.move(1, 99); // código inválido
  assert.equal(m.game().board, '    X    ');
  m.move(1, encodeCell(0));
  assert.equal(m.game().board, 'O   X    ');
  for (const c of m.clients) assert.equal(c.world.entity('game').read(Game).board, m.game().board, 'os clientes concordam com o host');
});

test('partida completa: o X vence, a linha fica marcada, e a revanche troca as marcas', async () => {
  const m = await match();
  m.run(30);
  for (const [who, cell] of [[0, 0], [1, 3], [0, 1], [1, 4], [0, 2]] as const) m.move(who, encodeCell(cell));
  assert.equal(m.game().status, 'won');
  assert.equal(m.game().winner, 'X');
  assert.match(m.hud(0), /você venceu/);
  assert.match(m.hud(1), /você perdeu/);
  m.move(1, encodeCell(8)); // acabou: nada muda
  assert.equal(m.game().board, 'XXXOO    ');
  m.move(1, 10); // o perdedor pede a revanche
  assert.equal(m.game().status, 'playing');
  assert.equal(m.game().board, EMPTY_BOARD);
  assert.equal(m.game().x, 'p2', 'marcas trocadas: quem perdeu começa');
  assert.equal(m.game().o, 'p1');
});

test('empate: o tabuleiro enche sem linha e os dois veem "empate"', async () => {
  const m = await match();
  m.run(30);
  // X O X / X O O / O X X  (sem linha)
  const order = [[0, 0], [1, 1], [0, 2], [1, 5], [0, 3], [1, 6], [0, 7], [1, 4], [0, 8]] as const;
  for (const [who, cell] of order) m.move(who, encodeCell(cell));
  assert.equal(m.game().status, 'draw');
  assert.equal(m.game().winner, '');
  assert.match(m.hud(0), /empate/);
  assert.match(m.hud(1), /empate/);
});

test('clique: joga na sua vez, ignora casa ocupada e a vez do outro, e depois do fim o clique pede a revanche', async () => {
  const m = await match();
  m.run(30);
  const [a, b] = [m.clients[0]!.world, m.clients[1]!.world];
  const sent: number[] = [];
  assert.equal(clickCell(b, 4, (c) => sent.push(c)), 'ignored', 'não é a vez do O');
  assert.equal(clickCell(a, 4, (c) => sent.push(c)), 'played');
  assert.deepEqual(sent, [encodeCell(4)]);
  m.move(0, encodeCell(4));
  m.run(20);
  assert.equal(clickCell(b, 4, (c) => sent.push(c)), 'ignored', 'casa ocupada');
  for (const [who, cell] of [[1, 0], [0, 1], [1, 3], [0, 7]] as const) m.move(who, encodeCell(cell)); // X vence pela coluna 1
  assert.equal(m.game().status, 'won');
  assert.equal(clickCell(a, 0, (c) => sent.push(c)), 'rematch');
  assert.equal(sent.at(-1), 10);
});

test('o oponente fecha a aba: o outro vê o aviso na hora, e a vaga é liberada depois da tolerância', async () => {
  const m = await match();
  m.run(30);
  m.clients[1]!.net.client.close(); // o convidado fechou a aba
  m.run(10);
  assert.equal(m.game().away, 'p2');
  assert.match(m.hud(0), /oponente desconectou/);
  m.run(700); // passou a tolerância do servidor
  assert.equal(m.game().o, '', 'vaga liberada');
  assert.equal(m.game().status, 'waiting');
  assert.match(m.hud(0), /aguardando/);
});
