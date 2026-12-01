import type { Link } from '@vibe-engine/net';

/** O pedaço de um `RTCDataChannel` de que o link precisa (os testes imitam em memória). */
export interface ChannelLike {
  readonly readyState: string;
  send(data: string): void;
  addEventListener(type: 'open' | 'close' | 'error', listener: () => void): void;
  addEventListener(type: 'message', listener: (e: { data: unknown }) => void): void;
  close(): void;
}

/**
 * Um canal de dados confiável e ordenado do atyha vira um `Link` da engine, o mesmo contrato do WebSocket e do loopback:
 * o `RoomHub` e o `RoomClient` não sabem que por baixo é WebRTC. O que é enviado antes de o canal abrir espera na fila.
 * Só o canal confiável (tudo em ordem, como o WebSocket); sem `datagrams`, `reliable: false` é ignorado.
 */
export function channelLink(channel: ChannelLike): Link {
  const inbox: unknown[] = [];
  const outbox: string[] = [];
  let closed = channel.readyState === 'closing' || channel.readyState === 'closed';
  const flush = () => { while (outbox.length && channel.readyState === 'open') channel.send(outbox.shift()!); };
  channel.addEventListener('open', flush);
  channel.addEventListener('message', (e) => { try { inbox.push(JSON.parse(String(e.data))); } catch { /* mensagem inválida: ignora */ } });
  channel.addEventListener('close', () => { closed = true; });
  channel.addEventListener('error', () => { closed = true; });
  return {
    send(message) {
      if (closed) return;
      outbox.push(JSON.stringify(message));
      flush();
    },
    receive: () => inbox.splice(0),
    close() { closed = true; channel.close(); },
    get closed() { return closed; },
  };
}
