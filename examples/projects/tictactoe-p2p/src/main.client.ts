/**
 * Código só do navegador: o clique no tabuleiro vira o input `move`. A engine não tem (ainda) uma ação "posição do ponteiro",
 * então o clique é convertido na casa aqui. O resto (sala, lista, link, QR, reconexão) é do `@vibe-engine/p2p`.
 */
import type { World } from '@vibe-engine/core';
import type { RoomClient } from '@vibe-engine/net';
import config from '../vibe.config.ts';
import { clickCell } from './ui/board-input.ts';
import { cellAt } from './systems/view.system.ts';

// A entrada gerada pelo `vibe dev` termina de subir o jogo (e escolher sala/entrar) antes de expor `__vibe.net`.
const vibe = globalThis as unknown as { __vibe?: { world: World; net?: RoomClient } };
while (!vibe.__vibe?.net) await new Promise((r) => setTimeout(r, 100));
const { world, net } = vibe.__vibe as { world: World; net: RoomClient };

const canvas = document.querySelector<HTMLCanvasElement>('#game canvas')!;
canvas.addEventListener('pointerdown', (e) => {
  const client = net.net;
  if (!client?.player) return; // ainda no lobby
  const rect = canvas.getBoundingClientRect();
  const k = (config.render?.width ?? 480) / rect.width;
  const cell = cellAt((e.clientX - rect.left - rect.width / 2) * k, (e.clientY - rect.top - rect.height / 2) * k);
  if (cell < 0) return;
  // O input `move` vale por um instante: depois volta a zero (o sistema só age quando o código muda).
  clickCell(world, cell, (code) => { client.input.set('move', code); setTimeout(() => client.input.set('move', 0), 100); });
});
