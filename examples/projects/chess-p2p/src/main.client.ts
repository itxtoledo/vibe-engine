/**
 * Código só do navegador: o clique no tabuleiro vira um lance. A engine não tem (ainda) uma ação "posição do ponteiro", então
 * o clique é convertido na casa aqui e mandado como o input `move`. O resto (sala, lista, link, QR, reconexão) é do `@vibe-engine/p2p`.
 */
import type { World } from '@vibe-engine/core';
import type { RoomClient } from '@vibe-engine/net';
import config from '../vibe.config.ts';
import type { Promotion } from './rules/chess.ts';
import { clickSquare } from './ui/board-input.ts';
import { squareAt, viewColor } from './systems/view.system.ts';

// A entrada gerada pelo `vibe dev` termina de subir o jogo (e escolhe sala/entrar) antes de expor `__vibe.net`.
const vibe = globalThis as unknown as { __vibe?: { world: World; net?: RoomClient } };
while (!vibe.__vibe?.net) await new Promise((r) => setTimeout(r, 100));
const { world, net } = vibe.__vibe as { world: World; net: RoomClient };

let promotion: Promotion = 'q';
const canvas = document.querySelector<HTMLCanvasElement>('#game canvas')!;
canvas.addEventListener('pointerdown', (e) => {
  const client = net.net;
  if (!client?.player) return; // ainda no lobby
  const rect = canvas.getBoundingClientRect();
  const k = (config.render?.width ?? 640) / rect.width;
  const sq = squareAt((e.clientX - rect.left - rect.width / 2) * k, (e.clientY - rect.top - rect.height / 2) * k, viewColor(world, world.localPlayer));
  // O input `move` vale por um instante: depois volta a zero (o sistema só age quando o código muda).
  if (sq >= 0) clickSquare(world, sq, (code) => { client.input.set('move', code); setTimeout(() => client.input.set('move', 0), 100); }, { promotion });
});
// Promoção: 1 dama, 2 torre, 3 bispo, 4 cavalo (vale para o próximo lance de peão que chegar ao fim).
addEventListener('keydown', (e) => { const p = ({ Digit1: 'q', Digit2: 'r', Digit3: 'b', Digit4: 'n' } as Record<string, Promotion>)[e.code]; if (p) promotion = p; });
