/**
 * Canal sem garantia por WebRTC (DataChannel não ordenado, sem retransmissão), negociado pelo
 * próprio link confiável (WebSocket). Código shared: o `RTCPeerConnection` vem de fora (o do
 * browser, ou `node-datachannel/polyfill` no servidor Node).
 *
 * O link devolvido começa só com o canal confiável; quando o DataChannel abre, `datagrams`
 * vira true e `send(m, { reliable: false })` passa a ir por ele. Se o WebRTC falhar (UDP
 * bloqueado, NAT), tudo continua pelo WebSocket: o jogo não percebe.
 */
import type { Link } from './protocol.ts';

/** Mensagem de sinalização (oferta/resposta SDP e candidatos ICE), que nunca chega ao jogo. */
interface RtcSignal { t: 'rtc'; sdp?: { type: string; sdp: string }; candidate?: RTCIceCandidateInit | null }

export interface RtcOptions {
  /** Construtor do `RTCPeerConnection` (browser: o global; Node: `node-datachannel/polyfill`). */
  RTCPeerConnection: new (config?: RTCConfiguration) => RTCPeerConnection;
  /** STUN/TURN (padrão: nenhum; servidor com IP público e cliente que o alcança não precisam). */
  iceServers?: RTCIceServer[];
  /** Cria a conexão (servidor: para passar portas e UDP mux da libdatachannel). Padrão: `new RTCPeerConnection({ iceServers })`. */
  createPeer?: () => RTCPeerConnection;
  /** IP anunciado nos candidatos locais (servidor em contêiner/NAT 1:1: o IP público no lugar do interno). */
  announcedIp?: string;
}

/** Troca o endereço de um candidato ICE (`candidate:<f> <c> <proto> <prio> <ip> <port> typ ...`). */
export function announce(candidate: string, ip: string): string {
  const parts = candidate.split(' ');
  if (parts.length > 5) parts[4] = ip;
  return parts.join(' ');
}
const announceSdp = (sdp: string, ip: string) => sdp.replace(/^a=(candidate:.*)$/gm, (_, c: string) => `a=${announce(c, ip)}`);

const isSignal = (m: unknown): m is RtcSignal => typeof m === 'object' && m !== null && (m as { t?: unknown }).t === 'rtc';

/** Junta o link confiável e o DataChannel num `Link` só. */
function combined(base: Link, state: { channel: RTCDataChannel | null; inbox: unknown[]; onSignal: (s: RtcSignal) => void; close: () => void }): Link {
  return {
    send(m, o) {
      const ch = state.channel;
      if (o?.reliable === false && ch && ch.readyState === 'open') {
        try { ch.send(JSON.stringify(m)); return; } catch { /* canal caiu: vai pelo confiável */ }
      }
      base.send(m);
    },
    receive() {
      const out = state.inbox.splice(0);
      for (const m of base.receive()) { if (isSignal(m)) state.onSignal(m); else out.push(m); }
      return out;
    },
    close() { state.close(); base.close(); },
    get closed() { return base.closed; },
    get datagrams() { return state.channel?.readyState === 'open'; },
  };
}

function wire(channel: RTCDataChannel, inbox: unknown[]) {
  channel.onmessage = (e) => { try { inbox.push(JSON.parse(String(e.data))); } catch { /* mensagem inválida: ignora */ } };
}

/** Cliente: abre o DataChannel e negocia pelo link confiável. Devolve na hora; `datagrams` liga quando abrir. */
export function upgradeLink(base: Link, opts: RtcOptions): Link {
  const pc = opts.createPeer?.() ?? new opts.RTCPeerConnection({ iceServers: opts.iceServers ?? [] });
  const channel = pc.createDataChannel('vibe', { ordered: false, maxRetransmits: 0 });
  const state = { channel: null as RTCDataChannel | null, inbox: [] as unknown[], onSignal: (s: RtcSignal) => void apply(s), close: () => { try { pc.close(); } catch { /* já fechada */ } } };
  wire(channel, state.inbox);
  channel.onopen = () => { state.channel = channel; };
  channel.onclose = () => { state.channel = null; };
  pc.onicecandidate = (e) => { if (e.candidate) base.send({ t: 'rtc', candidate: e.candidate.toJSON() } satisfies RtcSignal); };
  const apply = async (s: RtcSignal) => {
    try {
      if (s.sdp) await pc.setRemoteDescription(s.sdp as RTCSessionDescriptionInit);
      else if (s.candidate) await pc.addIceCandidate(s.candidate);
    } catch { /* negociação falhou: segue só pelo confiável */ }
  };
  void (async () => {
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      base.send({ t: 'rtc', sdp: { type: offer.type, sdp: offer.sdp ?? '' } } satisfies RtcSignal);
    } catch { /* sem WebRTC: segue só pelo confiável */ }
  })();
  return combined(base, state);
}

/** Servidor: responde à oferta do cliente quando ela chegar pelo link confiável. */
export function acceptRtc(base: Link, opts: RtcOptions): Link {
  let pc: RTCPeerConnection | null = null;
  const pending: RtcSignal[] = []; // candidatos que chegaram antes da oferta
  const state = {
    channel: null as RTCDataChannel | null,
    inbox: [] as unknown[],
    onSignal: (s: RtcSignal) => void handle(s),
    close: () => { try { pc?.close(); } catch { /* já fechada */ } },
  };
  const handle = async (s: RtcSignal) => {
    try {
      if (s.sdp?.type === 'offer' && !pc) {
        pc = opts.createPeer?.() ?? new opts.RTCPeerConnection({ iceServers: opts.iceServers ?? [] });
        pc.onicecandidate = (e) => {
          if (!e.candidate) return;
          const c = e.candidate.toJSON();
          base.send({ t: 'rtc', candidate: opts.announcedIp && c.candidate ? { ...c, candidate: announce(c.candidate, opts.announcedIp) } : c } satisfies RtcSignal);
        };
        pc.ondatachannel = (e) => {
          const ch = e.channel;
          wire(ch, state.inbox);
          const open = () => { state.channel = ch; };
          if (ch.readyState === 'open') open(); else ch.onopen = open;
          ch.onclose = () => { state.channel = null; };
        };
        await pc.setRemoteDescription(s.sdp as RTCSessionDescriptionInit);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        const sdp = answer.sdp ?? '';
        base.send({ t: 'rtc', sdp: { type: answer.type, sdp: opts.announcedIp ? announceSdp(sdp, opts.announcedIp) : sdp } } satisfies RtcSignal);
        for (const c of pending.splice(0)) if (c.candidate) await pc.addIceCandidate(c.candidate);
      } else if (s.candidate) {
        if (pc?.remoteDescription) await pc.addIceCandidate(s.candidate);
        else pending.push(s);
      }
    } catch { /* negociação falhou: o cliente segue pelo confiável */ }
  };
  return combined(base, state);
}
