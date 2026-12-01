/**
 * Multiplayer sem servidor (`net.transport: 'p2p'`): quem cria a sala roda o `RoomHub` da engine na própria aba; os outros
 * entram pelo código (ou pela lista de salas públicas) por WebRTC, com o atyha. Para o jogo nada muda: o lobby, as salas
 * (`*.room.ts`) e os eventos (`NetListRooms`, `NetJoinRoom`...) são os de sempre, só o transporte é outro.
 */
import { JoinError, joinPeer } from 'atyha';
import type { World, netSettings } from '@vibe-engine/core';
import { createRoomClient, createRoomHub, type RoomClient, type RoomClientOptions, type RoomDef, type RoomHubOptions } from '@vibe-engine/net';
import { channelLink } from './channel-link.ts';
import { startP2pHost } from './host.ts';
import { createMenu, type Choice } from './menu.ts';
import { codeFromUrl, roomUrl } from './room-url.ts';
import { ticker } from './ticker.ts';
import { watchRooms } from './watch.ts';

export interface P2pOptions {
  /** Id do jogo no atyha (longo e aleatório): separa as suas salas e a lista pública das de outros programas. */
  app: string;
  /** Nome do jogo na tela inicial. */
  title: string;
  rooms: RoomDef<any>[];
  createWorld: RoomHubOptions['createWorld'];
  version?: string;
  tickRate: number;
  /** `netSettings(config)`: o ajuste fino de rede do `vibe.config.ts` vale igual aqui. */
  settings: ReturnType<typeof netSettings>;
  /** Cena de lobby local do jogo (`config.startScene`); `NetLeaveRoom` volta para ela. */
  lobbyScene?: string;
  /** Jogo sem `*.room.ts`: entra direto na sala única. */
  autoJoin?: { type?: string };
  /** Pessoas ao mesmo tempo, o host incluído (padrão 16). */
  maxPeers?: number;
  iceServers?: string[];
}

export interface P2p {
  readonly client: RoomClient;
  /** Um passo do relógio fixo do cliente (o mesmo `tick` do `createRoomClient`). */
  tick(): void;
}

const JOIN_ERRORS: Record<string, string> = { bad_code: 'código inválido', no_room: 'sala não encontrada', wrong_password: 'senha errada', no_relay: 'nenhum relay respondeu', no_answer: 'a sala não respondeu', cancelled: 'cancelado' };
const describe = (err: unknown) => (err instanceof JoinError ? (err.code === 'rejected' ? `recusado: ${err.message}` : JOIN_ERRORS[err.code] ?? err.message) : (err as Error).message);

export async function connectP2p(world: World, o: P2pOptions): Promise<P2p> {
  const menu = createMenu(o.title);
  const tickMs = 1000 / o.tickRate;
  const { rtc: _rtc, ...serverSettings } = o.settings.server; // o `rtc` do config é do servidor WebRTC; aqui o transporte é o atyha
  const clientOptions = (extra: Partial<RoomClientOptions>): RoomClientOptions => ({
    ...o.settings.client,
    ...(o.version ? { version: o.version } : {}),
    ...(o.lobbyScene ? { lobbyScene: o.lobbyScene } : {}),
    ...(o.autoJoin ? { autoJoin: o.autoJoin } : {}),
    ...extra,
  });

  let shared = false;
  const share = async () => {
    const url = location.href;
    try {
      if (navigator.share) await navigator.share({ title: o.title, url });
      else { await navigator.clipboard.writeText(url); alert('link copiado!'); }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') prompt('Copie o link da sala:', url);
    }
  };
  /** A sala na URL (`#sala=CODIGO`) e os botões de compartilhar e de QR code. */
  const publish = (code: string) => {
    history.replaceState(null, '', roomUrl(location.href, code));
    if (!shared) { shared = true; menu.actions({ share: () => void share(), qr: () => menu.qr(location.href) }); }
  };

  const host = async (c: Extract<Choice, { role: 'host' }>): Promise<P2p> => {
    void menu.show('criando a sala', 'Abrindo a sala nos relays...');
    const hub = createRoomHub({ rooms: o.rooms, createWorld: o.createWorld, yieldAwaySeats: true, ...(o.version ? { version: o.version } : {}), ...serverSettings });
    await hub.ready();
    const h = startP2pHost({
      hub, app: o.app, password: c.password, maxPeers: o.maxPeers ?? 16,
      ...(c.listing ? { listing: c.listing } : {}),
      ...(o.iceServers ? { iceServers: o.iceServers } : {}),
      onOpen: (code) => { publish(code); menu.waitingFor(code, !!c.listing, { share: () => void share(), qr: () => menu.qr(location.href), play: () => menu.hide() }); },
    });
    ticker(tickMs, () => { hub.tick(); h.tick(); });
    const client = createRoomClient(world, h.local, clientOptions({}));
    return { client, tick: () => client.tick() };
  };

  const join = async (c: Extract<Choice, { role: 'join' }>): Promise<P2p> => {
    void menu.show('entrando...', 'Procurando a sala nos relays.');
    const connectLink = async () => channelLink((await joinPeer({ app: o.app, code: c.code, password: c.password, timeoutMs: 15_000, ...(o.iceServers ? { ice: o.iceServers.map((urls) => ({ urls })) } : {}) })).reliable);
    const link = await connectLink();
    publish(c.code);
    // Recarregou a página? A sessão (sala + token, guardada na aba) devolve a mesma vaga na sala do host.
    const key = `vibe:${o.title}:p2p:${c.code}`;
    const session = { load: () => { try { return JSON.parse(sessionStorage.getItem(key) ?? 'null'); } catch { return null; } }, save: (s: { room: string; token: string } | null) => { try { s ? sessionStorage.setItem(key, JSON.stringify(s)) : sessionStorage.removeItem(key); } catch { /* sem storage */ } } };
    let fails = 0;
    const reconnect = async () => {
      try { const l = await connectLink(); fails = 0; return l; } catch (err) {
        if (++fails >= 3) void menu.show('partida encerrada', 'O host saiu da sala ou a conexão caiu.', [{ id: 'again', label: 'voltar ao início' }]).then(() => location.reload());
        throw err;
      }
    };
    const client = createRoomClient(world, link, clientOptions({ session, reconnect, reconnectAttempts: 3 }));
    menu.hide();
    return { client, tick: () => client.tick() };
  };

  // Link com `#sala=CODIGO`: entra direto, sem passar pela tela inicial (só na primeira vez).
  let fromUrl = codeFromUrl(location.href);
  let again: { code?: string; error?: string } = {};
  for (;;) {
    const choice: Choice = fromUrl ? { role: 'join', code: fromUrl, password: '' } : await menu.pick({ ...again, watch: (cb) => watchRooms(o.app, cb) });
    fromUrl = null;
    again = {};
    try {
      return choice.role === 'host' ? await host(choice) : await join(choice);
    } catch (err) {
      await menu.show('não deu', describe(err), [{ id: 'back', label: 'voltar' }]);
      if (choice.role === 'join' && err instanceof JoinError && err.code === 'wrong_password') again = { code: choice.code, error: 'esta sala tem senha' };
      else history.replaceState(null, '', location.pathname + location.search);
    }
  }
}
