/** Linhas do painel de debug de rede (F3) a partir de `client.stats`. Puro: testável sem browser. */
import type { NetClient } from './client.ts';

export function netDebugLines(stats: NetClient['stats'] | null | undefined, player?: string | null): string[] {
  if (!stats) return ['rede: fora de uma sala'];
  const ms = (v: number) => `${Math.round(v)} ms`;
  return [
    `rede${player ? ` · ${player}` : ''}`,
    `ping ${stats.rtt ? ms(stats.rtt) : '…'}  ±${ms(stats.jitter)}`,
    `snapshots: maior intervalo ${ms(stats.gapMs)} · travadas ${stats.stalls}`,
    `inputs atrasados no servidor ${stats.lateInputs}`,
    `à frente ${stats.lead} ticks · fila ${stats.buffer} · ajustes ${stats.adjustments}`,
    `correções ${stats.corrections} (suas ${stats.ownCorrections}) · outros desenhados ${ms(stats.interpDelay * 1000 / 60)} atrás`,
  ];
}
