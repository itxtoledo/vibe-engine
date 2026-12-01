import { uiThemeProblem, type UiTheme } from './ui-theme.ts';

/**
 * `vibe.config.ts` (RFC-001 §2): um por projeto, lido pela CLI. Cenas,
 * componentes e eventos vêm da descoberta por sufixo, não daqui.
 */

export interface VibeConfig {
  name?: string;
  dimension: '2d' | '3d';
  /** Ticks por segundo. Padrão 60. */
  tickRate?: number;
  /** Cena que `vibe run`/`vibe dev` abrem sem `--scene`. */
  startScene?: string;
  /** Caminho do `*.input.ts`, relativo ao `vibe.config.ts`. */
  input?: string;
  render?: { width?: number; height?: number; background?: string; scale?: 'integer' | 'fit' };
  /** Física do adapter da dimensão. `false` desliga. Padrão: ligada, com os padrões do adapter. */
  physics?: false | { gravity?: [number, number] | [number, number, number]; pixelsPerMeter?: number };
  /**
   * Volume inicial por bus (0..1), no browser. Som posicional (#119): até `refDistance` o volume é cheio,
   * cai com `rolloff` e para de cair em `maxDistance` (px em 2D, metros em 3D; padrões 300/2000/1 e 5/60/1).
   */
  audio?: { volumes?: Partial<Record<'master' | 'music' | 'sfx' | 'ui', number>>; refDistance?: number; maxDistance?: number; rolloff?: number };
  /**
   * Multiplayer (RFC-004): com isto, `vibe dev` sobe o servidor do jogo junto e o
   * browser vira cliente (predição + reconciliação). `vibe serve` roda o servidor.
   */
  net?: NetConfig;
  /** Tema da UI: fonte, cor e estilos nomeados com estados (`ui.styles.button`, `UiStyle({ use })`). */
  ui?: UiTheme;
  /** Capabilities do agente (ainda não aplicadas pela CLI). */
  agent?: { capabilities?: string[] };
}

/**
 * Rede (RFC-004). Tudo opcional: sem um campo, vale o padrão da engine. `vibe net bench`
 * mede o efeito de cada mudança.
 */
export interface NetConfig {
  /** Porta do servidor no `vibe dev`/`vibe serve` (padrão 8787). */
  port?: number;
  /** Onde o browser conecta (`/ws` no build: mesmo servidor da página). */
  url?: string;
  /** Jogadores por sala sem `*.room.ts` (padrão 8). */
  maxPlayers?: number;
  /** Snapshots por segundo que o servidor manda (padrão tickRate / 3: 20 a 60 Hz). Mais = outros mais perto do presente, mais banda. */
  snapshotRate?: number;
  /** O mesmo em ticks entre snapshots (antigo; `snapshotRate` vence). */
  snapshotEvery?: number;
  /**
   * Quanto no passado as entidades dos outros jogadores (`NetOwner`) são desenhadas. `false` = sem interpolação (seguem a previsão).
   * - `delayMs`: atraso base (padrão: 2 intervalos de snapshot, 100 ms a 20 Hz). Cresce sozinho com o jitter da rede, até `maxMs`.
   * - `maxMs`: teto do atraso (padrão 250). Rede pior que isso extrapola em vez de atrasar mais.
   * - `extrapolateMs`: sem snapshot novo, quanto tempo os outros seguem a última direção antes de parar (padrão 100; 0 = param na hora).
   */
  interpolation?: { delayMs?: number; maxMs?: number; extrapolateMs?: number } | false;
  /** Correção do servidor maior que `teleport` (px no 2D, m no 3D) salta em vez de deslizar (respawn). Padrão 48 px / 2 m. */
  smoothing?: { teleport?: { px?: number; m?: number } };
  /**
   * Input do cliente. `targetBuffer`: ticks que o cliente tenta manter na fila do servidor (padrão 2; mais = aguenta mais
   * jitter, responde um pouco depois). `redundancy`: no transporte com datagramas, quantos inputs anteriores vão repetidos
   * em cada mensagem (padrão 3; um pacote perdido não perde o tiro).
   */
  input?: { targetBuffer?: number; redundancy?: number };
  /**
   * Previsão no cliente.
   * - `skipWhenMatching` (padrão true): snapshot igual ao previsto (números a até `tolerance`, padrão 0,01) não re-simula.
   * - `remote`: como prever os outros jogadores até o próximo snapshot. `'extrapolate'` (padrão) repete o último input
   *   deles; `'hold'` assume input neutro (menos tiros e pulos "chutados" que o outro não deu).
   */
  prediction?: { skipWhenMatching?: boolean; tolerance?: number; remote?: 'extrapolate' | 'hold' };
  /**
   * Transporte. `'websocket'` (padrão): tudo pelo WebSocket (TCP: pacote perdido segura os de trás).
   * `'webrtc'`: input e snapshots também por um canal WebRTC sem garantia (como UDP), negociado pelo
   * WebSocket; se não abrir (UDP bloqueado), segue tudo pelo WebSocket. O servidor precisa do pacote
   * `node-datachannel` e de UDP liberado.
   * `'p2p'`: sem servidor. A aba de quem cria a sala roda o servidor e os outros entram por um código (WebRTC pelo atyha);
   * precisa do pacote `@vibe-engine/p2p` e de `p2p.app`. O `vibe dev` não sobe servidor e o `vibe build` não gera um.
   */
  transport?: 'websocket' | 'webrtc' | 'p2p';
  /**
   * Só com `transport: 'p2p'`. `app`: o id do jogo no atyha, **longo e aleatório** (16 a 64 caracteres, gerado uma vez; não é segredo):
   * separa as suas salas e a lista de salas públicas das de qualquer outro programa que use o atyha. `maxPeers`: pessoas ao mesmo
   * tempo na aba do host, ele incluído (padrão 16).
   */
  p2p?: { app: string; maxPeers?: number };
  /**
   * WebRTC no servidor. `ports`: faixa UDP (abrir na máquina/contêiner); `udpMux`: uma porta UDP só (a primeira
   * da faixa) para todos; `announcedIp`: IP público quando o servidor roda em Docker/NAT (ou env `VIBE_RTC_IP`);
   * `iceServers`: URLs STUN/TURN (`'stun:stun.l.google.com:19302'`), usadas pelos dois lados.
   */
  rtc?: { ports?: [number, number]; udpMux?: boolean; announcedIp?: string; iceServers?: string[] };
  /**
   * Lag compensation das consultas com `by` (raycast/overlap). `false` desliga.
   * - `mode: 'validate'` (padrão): vale a posição que o atirador diz ter visto, se estiver a até `tolerance` do caminho real.
   * - `mode: 'rewind'`: o servidor volta os outros jogadores (`NetOwner`) para onde o atirador os desenhava e ignora o que o
   *   cliente diz (sem janela para inventar acerto). Para o que é desenhado no passado (personagens interpolados).
   * - `maxRewindMs` (ou `maxTicks`): o mais longe que volta no tempo (padrão 500 ms).
   */
  lagCompensation?: { mode?: 'validate' | 'rewind'; maxRewindMs?: number; maxTicks?: number; tolerance?: { px?: number; m?: number } } | false;
}

/** Padrões da engine para a rede (o cliente e o servidor leem daqui; `vibe info` mostra o efetivo). */
export const NET_DEFAULTS = {
  snapshotEvery: 3,
  interpolationTicks: 6,
  interpolationMaxTicks: 15,
  extrapolateTicks: 6,
  inputRedundancy: 3,
  prediction: { skipWhenMatching: true, tolerance: 0.01, remote: 'extrapolate' },
  targetBuffer: 2,
  teleport: { px: 48, m: 2 },
  lagCompensation: { maxTicks: 30, tolerance: { px: 32, m: 1 } },
} as const;

/** O que vale de fato com este config (padrões preenchidos), em ticks e em ms. */
export function effectiveNet(config: Pick<VibeConfig, 'net' | 'tickRate'>) {
  const tickRate = config.tickRate ?? 60;
  const { client, server } = netSettings(config);
  const every = server.snapshotEvery ?? NET_DEFAULTS.snapshotEvery;
  const interp = client.interpolationTicks ?? NET_DEFAULTS.interpolationTicks;
  const lag = server.lagCompensation === false ? false as const : {
    mode: server.lagCompensation?.mode ?? 'validate',
    maxTicks: server.lagCompensation?.maxTicks ?? NET_DEFAULTS.lagCompensation.maxTicks,
    tolerance: { ...NET_DEFAULTS.lagCompensation.tolerance, ...server.lagCompensation?.tolerance },
  };
  return {
    snapshotEvery: every,
    snapshotsPerSecond: Math.round((tickRate / every) * 100) / 100,
    interpolation: interp === 0 ? false as const : {
      ticks: interp,
      ms: Math.round((interp * 1000) / tickRate),
      maxMs: Math.round((Math.max(interp, client.interpolationMaxTicks ?? NET_DEFAULTS.interpolationMaxTicks) * 1000) / tickRate),
      extrapolateMs: Math.round(((client.extrapolateTicks ?? NET_DEFAULTS.extrapolateTicks) * 1000) / tickRate),
    },
    teleport: { ...NET_DEFAULTS.teleport, ...client.smoothMax },
    targetBuffer: client.targetBuffer ?? NET_DEFAULTS.targetBuffer,
    inputRedundancy: client.inputRedundancy ?? NET_DEFAULTS.inputRedundancy,
    prediction: { ...NET_DEFAULTS.prediction, ...client.prediction } as { skipWhenMatching: boolean; tolerance: number; remote: 'extrapolate' | 'hold' },
    lagCompensation: lag,
  };
}

const NET_KEYS = ['port', 'url', 'maxPlayers', 'snapshotRate', 'snapshotEvery', 'interpolation', 'smoothing', 'input', 'prediction', 'transport', 'p2p', 'rtc', 'lagCompensation'];

/** Primeiro problema do `net` do config (para o erro apontar o campo), ou null. */
export function netConfigProblem(net: unknown): string | null {
  if (typeof net !== 'object' || net === null || Array.isArray(net)) return `net: expected an object, got ${JSON.stringify(net)}`;
  const n = net as Record<string, unknown>;
  for (const k of Object.keys(n)) if (!NET_KEYS.includes(k)) return `net: unknown key '${k}' (known: ${NET_KEYS.join(', ')})`;
  const int = (v: unknown, min: number) => v === undefined || (Number.isInteger(v) && (v as number) >= min);
  const pos = (v: unknown) => v === undefined || (typeof v === 'number' && Number.isFinite(v) && v >= 0);
  const obj = (v: unknown, keys: string[]) => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k));
  if (!int(n.port, 1)) return `net.port: expected an integer port, got ${JSON.stringify(n.port)}`;
  if (n.url !== undefined && typeof n.url !== 'string') return `net.url: expected a string, got ${JSON.stringify(n.url)}`;
  if (!int(n.maxPlayers, 1)) return `net.maxPlayers: expected an integer ≥ 1, got ${JSON.stringify(n.maxPlayers)}`;
  if (n.snapshotRate !== undefined && !(typeof n.snapshotRate === 'number' && n.snapshotRate > 0)) return `net.snapshotRate: expected snapshots per second > 0, got ${JSON.stringify(n.snapshotRate)}`;
  if (!int(n.snapshotEvery, 1)) return `net.snapshotEvery: expected an integer ≥ 1, got ${JSON.stringify(n.snapshotEvery)}`;
  const i = n.interpolation;
  if (i !== undefined && i !== false && !(obj(i, ['delayMs', 'maxMs', 'extrapolateMs']) && (['delayMs', 'maxMs', 'extrapolateMs'] as const).every((k) => pos((i as Record<string, unknown>)[k]))))
    return `net.interpolation: expected false or { delayMs?, maxMs?, extrapolateMs? } (ms ≥ 0), got ${JSON.stringify(i)}`;
  const tol = (v: unknown) => v === undefined || (obj(v, ['px', 'm']) && pos((v as { px?: unknown }).px) && pos((v as { m?: unknown }).m));
  const sm = n.smoothing;
  if (sm !== undefined && !(obj(sm, ['teleport']) && tol((sm as { teleport?: unknown }).teleport))) return `net.smoothing: expected { teleport?: { px?: number ≥ 0, m?: number ≥ 0 } }, got ${JSON.stringify(sm)}`;
  const inp = n.input;
  if (inp !== undefined && !(obj(inp, ['targetBuffer', 'redundancy']) && int((inp as { targetBuffer?: unknown }).targetBuffer, 0) && int((inp as { redundancy?: unknown }).redundancy, 0))) return `net.input: expected { targetBuffer?: integer ≥ 0, redundancy?: integer ≥ 0 }, got ${JSON.stringify(inp)}`;
  const pr = n.prediction as Record<string, unknown> | undefined;
  if (pr !== undefined && !(obj(pr, ['skipWhenMatching', 'tolerance', 'remote']) && (pr.skipWhenMatching === undefined || typeof pr.skipWhenMatching === 'boolean') && pos(pr.tolerance) && (pr.remote === undefined || pr.remote === 'extrapolate' || pr.remote === 'hold')))
    return `net.prediction: expected { skipWhenMatching?: boolean, tolerance?: number ≥ 0, remote?: 'extrapolate' | 'hold' }, got ${JSON.stringify(pr)}`;
  const lag = n.lagCompensation;
  if (n.transport !== undefined && n.transport !== 'websocket' && n.transport !== 'webrtc' && n.transport !== 'p2p') return `net.transport: expected 'websocket', 'webrtc' or 'p2p', got ${JSON.stringify(n.transport)}`;
  const p2p = n.p2p as Record<string, unknown> | undefined;
  if (n.transport === 'p2p' && p2p === undefined) return "net.p2p: transport 'p2p' needs { app } (a long random id, e.g. 'my-game-' + 16 random hex digits)";
  if (p2p !== undefined && !(obj(p2p, ['app', 'maxPeers']) && typeof p2p.app === 'string' && p2p.app.length >= 16 && new TextEncoder().encode(p2p.app).length <= 64 && int(p2p.maxPeers, 2)))
    return `net.p2p: expected { app: a long random id of 16 to 64 bytes (it separates your rooms from other programs' on the public relays), maxPeers?: integer ≥ 2 }, got ${JSON.stringify(p2p)}`;
  const rt = n.rtc as Record<string, unknown> | undefined;
  const okPorts = (v: unknown) => v === undefined || (Array.isArray(v) && v.length === 2 && v.every((x) => Number.isInteger(x) && x > 0 && x < 65536) && (v[0] as number) <= (v[1] as number));
  if (rt !== undefined && !(obj(rt, ['ports', 'udpMux', 'announcedIp', 'iceServers']) && okPorts(rt.ports) && (rt.udpMux === undefined || typeof rt.udpMux === 'boolean') && (rt.announcedIp === undefined || typeof rt.announcedIp === 'string') && (rt.iceServers === undefined || (Array.isArray(rt.iceServers) && rt.iceServers.every((x) => typeof x === 'string')))))
    return `net.rtc: expected { ports?: [from, to], udpMux?: boolean, announcedIp?: string, iceServers?: string[] }, got ${JSON.stringify(rt)}`;
  const lg = lag as Record<string, unknown>;
  if (lag !== undefined && lag !== false && !(obj(lag, ['mode', 'maxRewindMs', 'maxTicks', 'tolerance']) && (lg.mode === undefined || lg.mode === 'validate' || lg.mode === 'rewind') && pos(lg.maxRewindMs) && int(lg.maxTicks, 0) && tol(lg.tolerance)))
    return `net.lagCompensation: expected false or { mode?: 'validate' | 'rewind', maxRewindMs?: number ≥ 0, maxTicks?: integer ≥ 0, tolerance?: { px?: number ≥ 0, m?: number ≥ 0 } }, got ${JSON.stringify(lag)}`;
  return null;
}

/**
 * O `net` do config traduzido nas opções do cliente (`createNetClient`/`createRoomClient`) e do
 * servidor (`createNetServer`/`startRoomServer`). Só os campos que o jogo definiu: o resto fica
 * no padrão da engine. Uma função para os dois lados, para nunca divergirem.
 */
export function netSettings(config: Pick<VibeConfig, 'net' | 'tickRate'>): {
  client: { interpolationTicks?: number; interpolationMaxTicks?: number; extrapolateTicks?: number; smoothMax?: { px?: number; m?: number }; targetBuffer?: number; inputRedundancy?: number; prediction?: NonNullable<NetConfig['prediction']> };
  server: { snapshotEvery?: number; lagCompensation?: { mode?: 'validate' | 'rewind'; maxTicks?: number; tolerance?: { px?: number; m?: number } } | false; rtc?: { ports?: [number, number]; udpMux?: boolean; announcedIp?: string; iceServers?: Array<{ urls: string }> } };
} {
  const net = config.net ?? {};
  const tickMs = 1000 / (config.tickRate ?? 60);
  const client: ReturnType<typeof netSettings>['client'] = {};
  const server: ReturnType<typeof netSettings>['server'] = {};
  const every = net.snapshotRate !== undefined ? Math.max(1, Math.round(1000 / net.snapshotRate / tickMs)) : net.snapshotEvery;
  if (every !== undefined) server.snapshotEvery = every;
  if (net.lagCompensation === false) server.lagCompensation = false;
  else if (net.lagCompensation) {
    const { maxRewindMs, ...rest } = net.lagCompensation;
    server.lagCompensation = { ...rest, ...(maxRewindMs !== undefined ? { maxTicks: Math.round(maxRewindMs / tickMs) } : {}) };
  }
  if (net.interpolation === false) client.interpolationTicks = 0;
  else {
    // Sem delayMs, o atraso base são 2 intervalos de snapshot: acompanha o snapshotRate do jogo.
    if (net.interpolation?.delayMs !== undefined) client.interpolationTicks = Math.round(net.interpolation.delayMs / tickMs);
    else if (every !== undefined) client.interpolationTicks = 2 * every;
    if (net.interpolation?.maxMs !== undefined) client.interpolationMaxTicks = Math.round(net.interpolation.maxMs / tickMs);
    if (net.interpolation?.extrapolateMs !== undefined) client.extrapolateTicks = Math.round(net.interpolation.extrapolateMs / tickMs);
  }
  if (net.smoothing?.teleport) client.smoothMax = net.smoothing.teleport;
  if (net.input?.targetBuffer !== undefined) client.targetBuffer = net.input.targetBuffer;
  if (net.input?.redundancy !== undefined) client.inputRedundancy = net.input.redundancy;
  if (net.prediction) client.prediction = net.prediction;
  if (net.transport === 'webrtc') {
    const { iceServers, ...rest } = net.rtc ?? {};
    server.rtc = { ...rest, ...(iceServers ? { iceServers: iceServers.map((urls) => ({ urls })) } : {}) };
  }
  return { client, server };
}

const KEYS = ['name', 'dimension', 'tickRate', 'startScene', 'input', 'render', 'physics', 'audio', 'net', 'ui', 'agent'];

export function defineConfig(config: VibeConfig): VibeConfig {
  const fail = (msg: string): never => { throw new Error(`defineConfig: ${msg}`); };
  if (!config || typeof config !== 'object') fail('expected an object');
  for (const key of Object.keys(config)) if (!KEYS.includes(key)) fail(`unknown key '${key}' (known: ${KEYS.join(', ')})`);
  if (config.dimension !== '2d' && config.dimension !== '3d') fail(`dimension: expected '2d' or '3d', got ${JSON.stringify(config.dimension)}`);
  if (config.tickRate !== undefined && (!Number.isInteger(config.tickRate) || config.tickRate <= 0)) fail(`tickRate: expected a positive integer, got ${config.tickRate}`);
  if (config.startScene !== undefined && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(config.startScene)) fail(`startScene: expected a kebab-case scene id, got ${JSON.stringify(config.startScene)}`);
  if (config.input !== undefined && !String(config.input).endsWith('.input.ts')) fail(`input: expected a path to a *.input.ts file, got ${JSON.stringify(config.input)}`);
  const g = config.physics ? config.physics.gravity : undefined;
  if (g !== undefined && (!Array.isArray(g) || g.length !== (config.dimension === '2d' ? 2 : 3) || !g.every(Number.isFinite))) fail(`physics.gravity: expected [${config.dimension === '2d' ? 'x, y' : 'x, y, z'}], got ${JSON.stringify(g)}`);
  if (config.net !== undefined) { const problem = netConfigProblem(config.net); if (problem) fail(problem); }
  const a = config.audio;
  if (a !== undefined) {
    const num = (v: unknown, ok: (n: number) => boolean) => v === undefined || (typeof v === 'number' && ok(v));
    const valid = typeof a === 'object' && a !== null
      && Object.keys(a).every((k) => ['volumes', 'refDistance', 'maxDistance', 'rolloff'].includes(k))
      && (a.volumes === undefined || (typeof a.volumes === 'object' && Object.entries(a.volumes).every(([k, v]) => ['master', 'music', 'sfx', 'ui'].includes(k) && num(v, (n) => n >= 0 && n <= 1))))
      && num(a.refDistance, (n) => n > 0) && num(a.maxDistance, (n) => n >= (a.refDistance ?? 0) && n > 0) && num(a.rolloff, (n) => n >= 0);
    if (!valid) fail(`audio: expected { volumes?: { master|music|sfx|ui: 0..1 }, refDistance?: number > 0, maxDistance?: number ≥ refDistance, rolloff?: number ≥ 0 }, got ${JSON.stringify(a)}`);
  }
  const ui = config.ui === undefined ? null : uiThemeProblem(config.ui);
  if (ui) fail(`ui: ${ui}`);
  return config;
}
