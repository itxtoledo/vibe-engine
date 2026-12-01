/** Regras (perft), a partida pela rede emulada (servidor + 2 clientes, sem browser) e o canal de dados do atyha. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openScene } from '@vibe-engine/cli';
import type { World } from '@vibe-engine/core';
import { createClock, createLoopback, createNetClient, createNetServer, type NetClient } from '@vibe-engine/net';
import { Game, Selection } from '../src/components/chess.component.ts';
import { clickSquare } from '../src/ui/board-input.ts';
import { START_FEN, applyMove, decodeMove, encodeMove, findMove, legalMoves, parseFen, parseSquare as sq, perft, statusOf, toFen } from '../src/rules/chess.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const code = (from: string, to: string, promo?: 'q' | 'r' | 'b' | 'n') => encodeMove(sq(from), sq(to), promo);

test('perft: contagem de lances legais bate com os valores de referência (roque, en passant, promoção, xeques descobertos)', () => {
  assert.equal(perft(parseFen(START_FEN), 4), 197281);
  assert.equal(perft(parseFen('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1'), 3), 97862); // kiwipete
  assert.equal(perft(parseFen('8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1'), 4), 43238);
  assert.equal(perft(parseFen('r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1'), 3), 9467); // promoções
});

test('lances especiais e fins de partida', () => {
  const play = (fen: string, ...moves: string[]) => moves.reduce((p, m) => { const mv = findMove(p, sq(m.slice(0, 2)), sq(m.slice(2, 4)), m[4] as 'q' | undefined); assert.ok(mv, `${m} is legal`); return applyMove(p, mv); }, parseFen(fen));
  assert.equal(toFen(play('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'e1g1')).split(' ')[0], 'r3k2r/8/8/8/8/8/8/R4RK1', 'roque curto move a torre');
  assert.equal(toFen(play(START_FEN, 'e2e4', 'a7a6', 'e4e5', 'd7d5', 'e5d6')).split(' ')[0], 'rnbqkbnr/1pp1pppp/p2P4/8/8/8/PPPP1PPP/RNBQKBNR', 'en passant captura o peão que passou');
  assert.equal(play('8/P7/8/8/8/8/8/k6K w - - 0 1', 'a7a8n').board[sq('a8')], 'N', 'promoção a cavalo');
  assert.equal(findMove(parseFen(START_FEN), sq('e2'), sq('e5')), null, 'peão não anda três casas');
  assert.equal(statusOf(play(START_FEN, 'f2f3', 'e7e5', 'g2g4', 'd8h4')), 'checkmate', 'mate do tolo');
  assert.equal(statusOf(parseFen('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1')), 'stalemate');
  assert.equal(statusOf(parseFen('8/8/8/4k3/8/3K4/8/8 w - - 0 1')), 'insufficient-material');
  assert.equal(legalMoves(parseFen('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1')).length, 3, 'rei em xeque: d1, f1 ou captura a torre');
});

test('código do lance: ida e volta', () => {
  for (const [from, to, promo] of [[0, 63, 'q'], [12, 28, 'n'], [48, 56, 'r'], [7, 0, 'b']] as const) assert.deepEqual(decodeMove(encodeMove(from, to, promo)), { from, to, promo });
  assert.equal(decodeMove(0), null);
});

/** Servidor + dois clientes ligados por `link`. */
async function match(link: (clock: ReturnType<typeof createClock>, seed: number) => { client: any; server: any }) {
  const clock = createClock();
  const sw = await openScene(root, { scene: 'chess' });
  const server = createNetServer(sw, { maxPlayers: 2, lagCompensation: false });
  const clients: Array<{ world: World; client: NetClient }> = [];
  for (const seed of [1, 2]) {
    const l = link(clock, seed);
    server.connect(l.server);
    const world = await openScene(root, { scene: 'chess' });
    clients.push({ world, client: createNetClient(world, l.client) });
  }
  const run = (ticks: number) => { for (let i = 0; i < ticks; i++) { clock.advance(1000 / 60); server.tick(); for (const c of clients) c.client.tick(); } };
  /** Um lance como o jogo faz: o valor vale por um tick e volta a zero. */
  const move = (who: 0 | 1, from: string, to: string, promo?: 'q' | 'r' | 'b' | 'n') => { clients[who]!.client.input.set('move', code(from, to, promo)); run(8); clients[who]!.client.input.set('move', 0); run(8); };
  return { sw, server, clients, run, move, game: () => sw.entity('game').read(Game) };
}
const emulated = (clock: ReturnType<typeof createClock>, seed: number) => createLoopback(clock, { latencyMs: 50, jitterMs: 8, seed });

test('dois jogadores: o primeiro joga de brancas, a partida começa só com os dois', async () => {
  const m = await match(emulated);
  m.run(30);
  assert.equal(m.game().white, 'p1');
  assert.equal(m.game().black, 'p2');
  assert.equal(m.game().status, 'playing');
  assert.match(String((m.clients[1]!.world.observe({ entityIds: ['hud-status'] }).entities['hud-status']!.UiText as { text: string }).text), /pretas · vez das brancas/);
});

test('o servidor decide: lance fora da vez ou ilegal é ignorado; lance válido chega nos dois lados', async () => {
  const m = await match(emulated);
  m.run(30);
  m.move(1, 'e7', 'e5'); // pretas, mas é a vez das brancas
  assert.equal(m.game().moves, 0);
  m.move(0, 'e2', 'e5'); // ilegal
  assert.equal(m.game().moves, 0);
  m.move(0, 'e2', 'e4');
  m.move(1, 'e7', 'e5');
  assert.equal(m.game().moves, 2);
  assert.equal(m.game().fen.split(' ')[0], 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR');
  for (const c of m.clients) assert.equal(c.world.entity('game').read(Game).fen, m.game().fen, 'os clientes concordam com o servidor');
});

test('mate do tolo pela rede: vencem as pretas; revanche troca as cores', async () => {
  const m = await match(emulated);
  m.run(30);
  m.move(0, 'f2', 'f3'); m.move(1, 'e7', 'e5'); m.move(0, 'g2', 'g4'); m.move(1, 'd8', 'h4');
  assert.equal(m.game().status, 'checkmate');
  assert.equal(m.game().winner, 'b');
  assert.match(String((m.clients[0]!.world.observe({ entityIds: ['hud-status'] }).entities['hud-status']!.UiText as { text: string }).text), /você perdeu · xeque-mate/);
  m.move(0, 'a2', 'a3'); // partida acabou: nada muda
  assert.equal(m.game().moves, 4);
  m.clients[1]!.client.input.press('rematch');
  m.run(20);
  assert.equal(m.game().status, 'playing');
  assert.equal(m.game().white, 'p2', 'cores trocadas');
  assert.equal(m.game().fen, START_FEN);
});

test('desistir encerra a partida e dá a vitória ao outro', async () => {
  const m = await match(emulated);
  m.run(30);
  m.clients[0]!.client.input.press('resign');
  m.run(20);
  assert.equal(m.game().status, 'resigned');
  assert.equal(m.game().winner, 'b');
});

test('clique: seleciona, mostra os destinos e manda o lance com o segundo clique', async () => {
  const m = await match(emulated);
  m.run(30);
  const w = m.clients[0]!.world;
  const sent: number[] = [];
  assert.equal(clickSquare(w, sq('e7'), (c) => sent.push(c)), 'cleared', 'peça do adversário não seleciona');
  assert.equal(clickSquare(w, sq('e2'), (c) => sent.push(c)), 'selected');
  assert.equal(w.entity('selection').read(Selection).from, sq('e2'));
  assert.equal(clickSquare(w, sq('e5'), (c) => sent.push(c)), 'cleared', 'destino ilegal limpa a seleção');
  clickSquare(w, sq('e2'), (c) => sent.push(c));
  assert.equal(clickSquare(w, sq('e4'), (c) => sent.push(c)), 'moved');
  assert.deepEqual(sent, [code('e2', 'e4')]);
});

test('o oponente fecha a aba: o outro vê o aviso na hora, e a vaga é liberada depois da tolerância', async () => {
  const clock = createClock();
  const sw = await openScene(root, { scene: 'chess' });
  const server = createNetServer(sw, { maxPlayers: 2, lagCompensation: false });
  const clients: Array<{ world: World; client: NetClient; net: ReturnType<typeof createLoopback> }> = [];
  for (const seed of [1, 2]) {
    const net = createLoopback(clock, { latencyMs: 20, seed });
    server.connect(net.server);
    const world = await openScene(root, { scene: 'chess' });
    clients.push({ world, client: createNetClient(world, net.client), net });
  }
  const run = (ticks: number) => { for (let i = 0; i < ticks; i++) { clock.advance(1000 / 60); server.tick(); for (const c of clients) if (!c.net.client.closed) c.client.tick(); } };
  const hud = () => String((clients[0]!.world.observe({ entityIds: ['hud-status'] }).entities['hud-status']!.UiText as { text: string }).text);
  run(30);
  assert.match(hud(), /sua vez/);
  clients[1]!.net.client.close(); // o convidado fechou a aba
  run(10);
  assert.equal(sw.entity('game').read(Game).away, 'p2');
  assert.match(hud(), /oponente desconectou/);
  run(700); // passou a tolerância do servidor
  assert.equal(sw.entity('game').read(Game).black, '', 'vaga liberada');
  assert.equal(sw.entity('game').read(Game).status, 'waiting');
  assert.match(hud(), /aguardando/);
});

