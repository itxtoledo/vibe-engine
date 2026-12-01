/** `Link` sobre WebSocket nativo (browser e Node 24 têm o mesmo `WebSocket` global). */
import type { Link } from './protocol.ts';
import { upgradeLink, type RtcOptions } from './rtc.ts';

/**
 * `rtc`: além do WebSocket, abre um canal WebRTC sem garantia para input e snapshots (o servidor precisa de
 * `rtc` também). `true` usa o `RTCPeerConnection` do browser; sem ele (ou se a negociação falhar), fica só o WebSocket.
 */
export function connectWebSocket(url: string, opts: { timeoutMs?: number; rtc?: boolean | RtcOptions } = {}): Promise<Link> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const inbox: unknown[] = [];
    let closed = false;
    const timer = setTimeout(() => { ws.close(); reject(new Error(`net: could not connect to ${url} in ${opts.timeoutMs ?? 5000} ms (is the server running? vibe dev starts it for projects with net in vibe.config.ts)`)); }, opts.timeoutMs ?? 5000);
    ws.addEventListener('message', (e) => { try { inbox.push(JSON.parse(String(e.data))); } catch { /* mensagem inválida: ignora */ } });
    ws.addEventListener('close', () => { closed = true; });
    ws.addEventListener('error', () => { if (ws.readyState !== WebSocket.OPEN) { clearTimeout(timer); reject(new Error(`net: could not connect to ${url}`)); } });
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      const link: Link = {
        send: (m) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); },
        receive: () => inbox.splice(0),
        close: () => { closed = true; ws.close(); },
        get closed() { return closed; },
      };
      const RTC = (globalThis as { RTCPeerConnection?: RtcOptions['RTCPeerConnection'] }).RTCPeerConnection;
      const rtc = opts.rtc === true ? (RTC ? { RTCPeerConnection: RTC } : null) : opts.rtc || null;
      resolve(rtc ? upgradeLink(link, rtc) : link);
    });
  });
}
