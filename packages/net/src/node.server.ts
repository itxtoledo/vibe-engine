/**
 * Servidor de jogo em Node (server-only): WebSocket (`ws`) + loop de tick fixo
 * em volta de um `NetServer`. Não entra no bundle do browser.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import type { World } from '@vibe-engine/core';
import { createNetServer, type NetServer, type NetServerOptions } from './server.ts';
import { createRoomHub, type RoomHub, type RoomHubOptions } from './hub.ts';
import type { Link } from './protocol.ts';
import { acceptRtc, type RtcOptions } from './rtc.ts';

/**
 * WebRTC no servidor (canal sem garantia para input e snapshots). Precisa do pacote opcional
 * `node-datachannel` no projeto. `ports`: faixa de portas UDP (a VPS precisa liberar; padrão: qualquer);
 * `udpMux`: uma porta UDP só para todas as conexões (a primeira da faixa).
 */
export interface ServerRtcOptions {
  iceServers?: RTCIceServer[];
  ports?: [number, number];
  udpMux?: boolean;
  /** IP público anunciado aos clientes (servidor em Docker/NAT: o contêiner só conhece o IP interno). Também lido de `VIBE_RTC_IP`. */
  announcedIp?: string;
}

async function rtcFor(opts: ServerRtcOptions | boolean | undefined): Promise<(((link: Link) => Link) & { closeAll(): void }) | null> {
  if (!opts) return null;
  const o = opts === true ? {} : opts;
  let mod: { RTCPeerConnection: RtcOptions['RTCPeerConnection'] };
  let core: { PeerConnection: new (name: string, config: Record<string, unknown>) => unknown };
  try {
    mod = await import('node-datachannel/polyfill') as never;
    core = await import('node-datachannel') as never;
  } catch {
    throw new Error("net: transport 'webrtc' needs the node-datachannel package on the server (pnpm add node-datachannel)");
  }
  let n = 0;
  const iceServers = (o.iceServers ?? []).flatMap((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]));
  const createPeer = () => new mod.RTCPeerConnection({
    peerConnection: new core.PeerConnection(`vibe-${++n}`, { iceServers, ...(o.ports ? { portRangeBegin: o.ports[0], portRangeEnd: o.ports[1] } : {}), ...(o.udpMux ? { enableIceUdpMux: true } : {}) }),
  } as RTCConfiguration);
  const open = new Set<Link>();
  const announcedIp = o.announcedIp ?? process.env.VIBE_RTC_IP;
  const wrap = (link: Link) => { const l = acceptRtc(link, { RTCPeerConnection: mod.RTCPeerConnection, createPeer, ...(announcedIp ? { announcedIp } : {}) }); open.add(l); return l; };
  // Ao fechar o servidor, fecha as conexões WebRTC (threads nativas seguram o processo vivo).
  return Object.assign(wrap, { closeAll: () => { for (const l of open) l.close(); open.clear(); } });
}

export interface GameServer {
  readonly port: number;
  readonly net: NetServer;
  readonly world: World;
  close(): Promise<void>;
}

/** Compressão do WebSocket (os browsers negociam sozinhos): o JSON dos snapshots repete chaves e cai ~2x. Mensagens pequenas (input) não comprimem. */
const DEFLATE = { threshold: 256 };

/** Mensagem maior que isso fecha a conexão (input é pequeno; isso barra abuso). */
const MAX_MESSAGE = 16 * 1024;

export function linkFromSocket(ws: WebSocket): Link {
  const inbox: unknown[] = [];
  let closed = false;
  ws.on('message', (data, binary) => {
    if (binary || (data as Buffer).length > MAX_MESSAGE) return void ws.close(1009, 'message too big');
    try { inbox.push(JSON.parse(String(data))); } catch { ws.close(1007, 'invalid JSON'); }
  });
  ws.on('close', () => { closed = true; });
  return {
    send: (m) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); },
    receive: () => inbox.splice(0),
    close: () => { closed = true; ws.close(); },
    get closed() { return closed; },
  };
}

export async function startGameServer(world: World, opts: NetServerOptions & { port?: number; host?: string; onError?: (err: Error) => void; rtc?: ServerRtcOptions | boolean } = {}): Promise<GameServer> {
  const net = createNetServer(world, opts);
  const rtc = await rtcFor(opts.rtc);
  const wss = new WebSocketServer({ port: opts.port ?? 0, host: opts.host ?? '127.0.0.1', maxPayload: MAX_MESSAGE, perMessageDeflate: DEFLATE });
  await new Promise<void>((resolve, reject) => { wss.once('listening', resolve); wss.once('error', reject); });
  wss.on('connection', (ws) => { const link = linkFromSocket(ws); net.connect(rtc ? rtc(link) : link); });
  // Tick fixo com acumulador (como no browser): o relógio do servidor é a referência dos clientes.
  let last = performance.now();
  let acc = 0;
  let failed = false;
  const timer = setInterval(() => {
    if (failed) return;
    const now = performance.now();
    acc = Math.min(acc + (now - last) / 1000, 5 * world.dt);
    last = now;
    try {
      while (acc >= world.dt) { net.tick(); acc -= world.dt; }
    } catch (err) {
      failed = true; // world envenenado: parar é o certo; quem chamou decide (log, reiniciar a sala)
      (opts.onError ?? ((e) => console.error(e)))(err as Error);
    }
  }, Math.max(1, Math.floor(1000 / world.tickRate / 2)));
  const address = wss.address();
  return {
    port: typeof address === 'object' && address ? address.port : opts.port ?? 0,
    net,
    world,
    close: () => new Promise((resolve) => { clearInterval(timer); rtc?.closeAll(); for (const c of wss.clients) c.terminate(); wss.close(() => resolve()); }),
  };
}

export interface RoomServer {
  readonly port: number;
  readonly hub: RoomHub;
  close(): Promise<void>;
}

/** Várias salas num processo: WebSocket + um loop de tick fixo que avança o lobby e todas as salas. */
export async function startRoomServer(opts: RoomHubOptions & { port?: number; host?: string; tickRate?: number; onError?: (err: Error) => void; staticDir?: string; rtc?: ServerRtcOptions | boolean }): Promise<RoomServer> {
  const hub = createRoomHub(opts);
  const rtc = await rtcFor(opts.rtc);
  await hub.ready();
  // Uma porta só: HTTP (cliente estático do `vibe build` e /health) + WebSocket no mesmo servidor (qualquer caminho, ex.: /ws).
  const http = createServer((req, res) => { void serveHttp(req, res, opts.staticDir, () => hub.rooms()); });
  const wss = new WebSocketServer({ server: http, maxPayload: MAX_MESSAGE, perMessageDeflate: DEFLATE });
  await new Promise<void>((ok, fail) => { http.once('error', fail); http.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', () => ok()); });
  wss.on('connection', (ws) => { const link = linkFromSocket(ws); hub.connect(rtc ? rtc(link) : link); });
  const dt = 1 / (opts.tickRate ?? 60);
  let last = performance.now();
  let acc = 0;
  let failed = false;
  const timer = setInterval(() => {
    if (failed) return;
    const now = performance.now();
    acc = Math.min(acc + (now - last) / 1000, 5 * dt);
    last = now;
    try {
      while (acc >= dt) { hub.tick(); acc -= dt; }
    } catch (err) {
      failed = true;
      (opts.onError ?? ((e) => console.error(e)))(err as Error);
    }
  }, Math.max(1, Math.floor(1000 * dt / 2)));
  const address = http.address();
  return {
    port: typeof address === 'object' && address ? address.port : opts.port ?? 0,
    hub,
    close: () => new Promise((done) => { clearInterval(timer); rtc?.closeAll(); for (const c of wss.clients) c.terminate(); wss.close(() => http.close(() => done())); }),
  };
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
  '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};

/** Arquivos estáticos (só dentro de `dir`), `/health` para o provedor, 404 no resto. */
async function serveHttp(req: IncomingMessage, res: ServerResponse, dir: string | undefined, rooms: () => unknown) {
  const path = decodeURIComponent((req.url ?? '/').split('?')[0]!);
  if (path === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); return void res.end(JSON.stringify({ ok: true, rooms: rooms() })); }
  if (!dir || (req.method !== 'GET' && req.method !== 'HEAD')) { res.writeHead(404); return void res.end(); }
  const root = resolve(dir);
  let file = resolve(join(root, path));
  if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403); return void res.end(); } // ../ fora da pasta
  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    const body = await readFile(file);
    // Assets do build têm hash no nome: cache longo. index.html sempre fresco (versão nova do jogo).
    const cache = file.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache';
    res.writeHead(200, { 'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'cache-control': cache });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.writeHead(404);
    res.end();
  }
}
