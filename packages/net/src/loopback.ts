/**
 * Rede em memória para testes e agentes: latência, jitter e perda com seed, num
 * relógio virtual (o teste avança o tempo).
 *
 * - `mode: 'reliable'` (padrão, como WebSocket/TCP): só o canal em ordem. Uma mensagem
 *   perdida é retransmitida depois de ~RTT + 200 ms e as que vêm atrás esperam por ela.
 * - `mode: 'unreliable'` (como WebTransport/WebRTC): o link tem também o canal sem garantia
 *   (`datagrams`). `send(m, { reliable: false })` perdida some e pode chegar fora de ordem;
 *   `send(m)` continua no canal em ordem.
 */
import { createRandom } from '@vibe-engine/core';
import type { Link } from './protocol.ts';

export interface NetClock {
  readonly now: number;
  advance(ms: number): void;
}

export function createClock(): NetClock {
  let now = 0;
  return { get now() { return now; }, advance(ms) { now += ms; } };
}

export interface LinkConditions {
  /** Ida, em ms (RTT = 2 × latency). */
  latencyMs?: number;
  /** Variação extra de 0 a jitterMs por mensagem. */
  jitterMs?: number;
  /** Porcentagem de mensagens perdidas (0–100), em cada sentido. */
  lossPercent?: number;
  /** `reliable`: só canal em ordem (a perdida atrasa e segura as de trás). `unreliable`: também datagramas (a perdida some). */
  mode?: 'reliable' | 'unreliable';
  seed?: number;
}

/** Espera da retransmissão no modo reliable, além do RTT (RTO mínimo típico do TCP). */
const RETRANSMIT_MS = 200;

export function createLoopback(clock: NetClock, conditions: LinkConditions = {}): { client: Link; server: Link; stats: { messages: number; bytes: number; up: number; down: number; lost: number } } {
  const random = createRandom(conditions.seed ?? 1);
  /** `up`/`down`: bytes cliente→servidor e servidor→cliente; `lost`: mensagens perdidas (retransmitidas ou descartadas). */
  const stats = { messages: 0, bytes: 0, up: 0, down: 0, lost: 0 };
  const latency = conditions.latencyMs ?? 0;
  const loss = (conditions.lossPercent ?? 0) / 100;
  let closed = false;
  const datagrams = conditions.mode === 'unreliable';
  const pipe = (dir: 'up' | 'down') => {
    const queue: Array<{ at: number; data: string }> = [];
    let last = 0; // o canal em ordem não entrega nada antes da anterior
    return {
      push(message: unknown, reliable: boolean) {
        if (closed) return;
        const data = JSON.stringify(message); // passa pelo fio: nada de referência compartilhada
        stats.messages++;
        stats.bytes += data.length;
        stats[dir] += data.length;
        let at = clock.now + latency + random.float() * (conditions.jitterMs ?? 0);
        if (loss > 0 && random.float() < loss) {
          stats.lost++;
          if (!reliable) return; // datagrama perdido: some
          at += 2 * latency + RETRANSMIT_MS; // retransmitida; em ordem, as de trás esperam por ela
        }
        if (reliable) { last = Math.max(last, at); at = last; }
        queue.push({ at, data });
        queue.sort((a, b) => a.at - b.at);
      },
      pull(): unknown[] {
        const out: unknown[] = [];
        while (queue.length && queue[0]!.at <= clock.now) out.push(JSON.parse(queue.shift()!.data));
        return out;
      },
    };
  };
  const up = pipe('up');
  const down = pipe('down');
  const side = (send: ReturnType<typeof pipe>, recv: ReturnType<typeof pipe>): Link => ({
    send: (m, o) => send.push(m, !(datagrams && o?.reliable === false)),
    receive: () => recv.pull(),
    close: () => { closed = true; },
    get closed() { return closed; },
    ...(datagrams ? { datagrams: true } : {}),
  });
  return { client: side(up, down), server: side(down, up), stats };
}
