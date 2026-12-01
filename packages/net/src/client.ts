/**
 * Cliente com predição e reconciliação (RFC-004). O cliente roda o mesmo jogo à
 * frente do servidor: aplica o próprio input na hora (sem esperar a rede), manda
 * o input marcado com o tick, e a cada snapshot volta ao estado oficial e
 * re-simula os ticks que o servidor ainda não viu com o input que guardou. Os
 * outros jogadores seguem o último input conhecido até o próximo snapshot.
 */
import { NET_DEFAULTS, componentById, type HitClaim, type InputValue, type NetState, type Vec3, type World } from '@vibe-engine/core';
import { positions } from './positions.ts';
import { PROTOCOL, type InputFrame, type Link, type RemoteEvent, type ServerMessage } from './protocol.ts';
import { applyDelta } from './delta.ts';

/** Quanto da correção visual sobra a cada tick. */
const SMOOTH = 0.88;

export interface NetClientOptions {
  version?: string;
  /** Token de um welcome anterior: volta como o mesmo jogador (reconexão). */
  token?: string;
  /** Correção maior que isto (px no 2D, m no 3D) é teletransporte (respawn) e não desliza. Padrão 48 px / 2 m. */
  smoothMax?: { px?: number; m?: number };
  /** Ticks de input que o cliente tenta manter na fila do servidor. Padrão 2. */
  targetBuffer?: number;
  /**
   * Ticks no passado em que as entidades dos outros jogadores (`NetOwner`) são desenhadas, deslizando
   * entre snapshots reais. Padrão 6 (100 ms a 60 Hz, dois intervalos de snapshot). 0 desliga.
   */
  interpolationTicks?: number;
  /** Teto do atraso adaptativo (ticks). Padrão 15 (250 ms a 60 Hz): rede pior que isso extrapola em vez de atrasar mais. */
  interpolationMaxTicks?: number;
  /** Sem snapshot novo, quantos ticks os outros seguem a última direção antes de parar. Padrão 6 (100 ms). 0 = param na hora. */
  extrapolateTicks?: number;
  /**
   * Previsão. `skipWhenMatching` (padrão true): quando o snapshot chega igual ao que este cliente previu
   * para aquele tick (números a até `tolerance`, padrão 0,01 px/m: a física re-simulada difere em milésimos),
   * não restaura nem re-simula (rollback só quando errou). `remote`: como prever os
   * outros jogadores até o próximo snapshot: `'extrapolate'` (padrão) repete o último input deles;
   * `'hold'` assume input neutro (menos coisas "chutadas", como tiros que o outro não deu).
   */
  prediction?: { skipWhenMatching?: boolean; tolerance?: number; remote?: 'extrapolate' | 'hold' };
  /** Inputs anteriores repetidos em cada mensagem, no canal sem garantia (padrão 3 com `link.datagrams`, 0 sem). */
  inputRedundancy?: number;
  /** Relógio em ms para o ping e os intervalos entre snapshots (padrão `performance.now`; testes passam o relógio virtual). */
  now?: () => number;
}

export interface NetClient {
  /** Um passo do relógio fixo: troca mensagens, reconcilia e avança 0, 1 ou 2 ticks (ajuste fino do adiantamento). */
  tick(): void;
  /** Input do jogador deste cliente (teclado/gamepad/agente escrevem aqui). */
  readonly input: { set(action: string, value: InputValue): void; press(action: string): void };
  readonly player: string | null;
  /** Para voltar como o mesmo jogador se a conexão cair. */
  readonly token: string;
  readonly ready: boolean;
  readonly rejected: { code: string; message: string } | null;
  /**
   * `corrections`: quantas vezes uma entidade foi corrigida pelo servidor (com deslocamento visual). `adjustments`: quantas
   * vezes o cliente mudou o quanto roda à frente. `rtt`/`jitter`: ping em ms (média móvel) e sua variação. `gapMs`: maior
   * intervalo entre snapshots no último segundo; `stalls`: intervalos acima de 150 ms (a rede segurou pacotes).
   * `lateInputs`: inputs deste jogador que chegaram tarde no servidor.
   */
  readonly stats: { snapshots: number; resimTicks: number; lead: number; buffer: number; corrections: number; adjustments: number; rtt: number; jitter: number; gapMs: number; stalls: number; lateInputs: number; ownCorrections: number; interpDelay: number; extrapolating: number; skipped: number };
}

export function createNetClient(world: World, link: Link, opts: NetClientOptions = {}): NetClient {
  const target = opts.targetBuffer ?? NET_DEFAULTS.targetBuffer;
  let player: string | null = null;
  let ready = false;
  let rejected: NetClient['rejected'] = null;
  let latest: { tick: number; ack: number; buffer: number; state: NetState } | null = null;
  const states = new Map<number, NetState>(); // snapshots inteiros recebidos: bases para as diferenças
  let snapAck = -1;
  const pendingEvents: RemoteEvent[] = [];
  const history = new Map<number, Record<string, InputValue>>();
  const pending: Array<[string, InputValue | 'press']> = [];
  const stats = { snapshots: 0, resimTicks: 0, lead: 0, buffer: 0, corrections: 0, adjustments: 0, rtt: 0, jitter: 0, gapMs: 0, stalls: 0, lateInputs: 0, ownCorrections: 0, interpDelay: 0, extrapolating: 0, skipped: 0 };
  const now = opts.now ?? (() => performance.now());
  let ticks = 0;
  let lastSnapAt = -1;
  const gaps: Array<[number, number]> = []; // [quando, intervalo] nos últimos 2 s
  const buffers: number[] = []; // fila de input no servidor nos últimos snapshots
  let sinceAdjust = 0;
  let waitFor = 0; // primeiro tick de input mandado depois do último ajuste
  let debt = 0; // ticks a segurar (estava à frente demais)
  let token = opts.token ?? '';
  link.send({ t: 'hello', protocol: PROTOCOL, version: opts.version ?? '', ...(opts.token ? { token: opts.token } : {}) });

  // Lag compensation: o que o jogador local acertou em cada tick (por consulta, em ordem) vai junto do input.
  // Na re-simulação, a mesma consulta repete o que ele viu (os alvos onde estavam na tela dele).
  const claims = new Map<number, HitClaim[][]>();
  const keyedClaims = new Map<number, Record<string, HitClaim[]>>();
  let resimulating = false;
  let calls = { frame: -1, n: 0 };
  world.hitAuthority = {
    resolve(w, by, query, key) {
      if (by !== player) return query(new Map());
      if (key !== undefined) {
        // Consulta com nome (projétil): o que o jogador viu vai por chave; só acertos viajam.
        const byKey = keyedClaims.get(w.frame) ?? {};
        if (resimulating) return query(new Map((byKey[key] ?? []).map((c): [string, Vec3] => [c.entity, c.at])));
        const hits = query(new Map());
        if (hits.length) { byKey[key] = hits.map((h) => ({ entity: h.entity, at: { x: h.at.x, y: h.at.y, z: h.at.z } })); keyedClaims.set(w.frame, byKey); }
        return hits;
      }
      if (calls.frame !== w.frame) calls = { frame: w.frame, n: 0 };
      const i = calls.n++;
      const list = claims.get(w.frame) ?? [];
      if (resimulating) return query(new Map((list[i] ?? []).map((c): [string, Vec3] => [c.entity, c.at])));
      const hits = query(new Map());
      list[i] = hits.map((h) => ({ entity: h.entity, at: { x: h.at.x, y: h.at.y, z: h.at.z } }));
      claims.set(w.frame, list);
      return hits;
    },
  };
  // Estado previsto nos ticks em que chegam snapshots: se o do servidor bater, a previsão acertou.
  const skipMatching = opts.prediction?.skipWhenMatching ?? NET_DEFAULTS.prediction.skipWhenMatching;
  const tolerance = opts.prediction?.tolerance ?? NET_DEFAULTS.prediction.tolerance;
  const holdRemote = opts.prediction?.remote === 'hold';
  const predicted = new Map<number, NetState>();
  let snapEvery = 1; // menor intervalo entre snapshots visto (o cliente não sabe o do servidor)
  let lastSnapTick = -1;
  let minSnapGap = Infinity;
  let writesSeen = world.externalWrites; // estado mudado fora de tick desde a última sincronização: não dá para pular
  const sent: InputFrame[] = [];
  let eventsThrough = -1; // eventos de ticks antes deste já foram entregues (snapshots podem repetir ou chegar fora de ordem)
  const step = () => {
    calls = { frame: -1, n: 0 };
    world.step(1);
    if (skipMatching && world.frame % snapEvery === 0) predicted.set(world.frame, world.netState());
  };

  const stepOnce = () => {
    const tick = world.frame;
    for (const [action, value] of pending.splice(0)) value === 'press' ? world.input.press(action, player!) : world.input.set(action, value, player!);
    step();
    const values = world.input.sampled(player!);
    history.set(tick, values);
    const hits = claims.get(tick);
    const keyed = keyedClaims.get(tick);
    // `view`: tick (fracionário) em que os outros estão desenhados; vai sempre (o servidor volta no tempo até ele no modo rewind).
    const view = renderAt >= 0 && delay ? { view: Math.round(renderAt * 100) / 100 } : {};
    const frame: InputFrame = { tick, values, ...view, ...(hits?.length ? { hits } : {}), ...(keyed ? { keyed } : {}) };
    // Canal sem garantia: o input vai sem segurar nada e repete os últimos ticks (um pacote perdido não perde o tiro).
    const redundancy = link.datagrams ? opts.inputRedundancy ?? NET_DEFAULTS.inputRedundancy : 0; // o canal sem garantia pode abrir depois (WebRTC)
    const prev = redundancy ? sent.slice(-redundancy) : [];
    link.send({ t: 'input', ...frame, snap: snapAck, ...(prev.length ? { prev } : {}) }, { reliable: false });
    // Na repetição vai só o que o servidor precisa: o tick, os valores e, se houve tiro, o que o jogador viu.
    sent.push(hits?.length || keyed ? frame : { tick, values });
    if (sent.length > 8) sent.shift();
  };

  // Interpolação das entidades dos outros jogadores: a posição desenhada é a do servidor no tick
  // `renderAt` (entre dois snapshots), aplicada como deslocamento visual sobre a simulação prevista.
  // Assim a mira (raycast/overlap com `by`) e os rótulos usam o que a tela mostra, sem tocar no estado.
  const delay = opts.interpolationTicks ?? NET_DEFAULTS.interpolationTicks;
  const maxDelay = Math.max(delay, opts.interpolationMaxTicks ?? NET_DEFAULTS.interpolationMaxTicks);
  const extrapolate = opts.extrapolateTicks ?? NET_DEFAULTS.extrapolateTicks;
  /** p90 dos intervalos entre snapshots nos últimos 2 s (ms). */
  const gapP90 = () => { if (!gaps.length) return 0; const s = gaps.map(([, g]) => g).sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(0.9 * s.length))]!; };
  /** Ticks no máximo para um projétil dos outros alcançar o presente (o resto do caminho ele já está certo). */
  const MAX_CATCH_UP = 6;
    const statePositions = new Map<number, Map<string, { x: number; y: number; z: number; owner: string; present: boolean }>>();
  const posOf = (tick: number) => {
    let m = statePositions.get(tick);
    if (m) return m;
    m = new Map();
    for (const [id, e] of states.get(tick)?.entities ?? []) {
      const net = e.components.NetOwner as { player?: string; view?: string } | undefined;
      const owner = net?.player;
      if (!owner) continue;
      const present = net.view === 'present';
      const t2 = e.components.Transform2D as { x: number; y: number } | undefined;
      const t3 = (e.components.Transform3D as { position: { x: number; y: number; z: number } } | undefined)?.position;
      if (t2) m.set(id, { x: t2.x, y: t2.y, z: 0, owner, present });
      else if (t3) m.set(id, { ...t3, owner, present });
    }
    statePositions.set(tick, m);
    return m;
  };
  const interpolated = new Set<string>();
  /** Projéteis dos outros (`view: 'present'`) saindo do ponto em que apareceram até o presente. */
  const catchUp = new Map<string, { off: { x: number; y: number; z: number }; n: number; left: number }>();
  let renderAt = -1; // tick do servidor desenhado (fracionário)
  let wasExtrapolating = false;
  const drawnAt = new Map<string, { x: number; y: number; z: number }>(); // onde cada um foi desenhado no tick anterior
  const errs = new Map<string, { x: number; y: number; z: number }>(); // diferença extrapolado → real, decaindo
  let delayNow = delay; // cresce na hora quando a rede segura pacotes; diminui devagar
  let calmSince = 0;
  const NetOwnerDef = () => componentById('NetOwner');
  const interpolate = () => {
    interpolated.clear();
    if (!delay || !player) { world.visualHidden.clear(); return; }
    const ticks = [...states.keys()].sort((a, b) => a - b);
    const newest = ticks.at(-1);
    if (newest === undefined) return;
    // Atraso adaptativo: cobre o p90 dos intervalos entre snapshots dos últimos 2 s (+1 tick de folga), entre o
    // atraso base e o teto. O p90 ignora o buraco raro (retransmissão do TCP), que a extrapolação cobre.
    const tickMs = 1000 / world.tickRate;
    const need = Math.min(maxDelay, Math.max(delay, Math.ceil(gapP90() / tickMs) + 1));
    if (need > delayNow) { delayNow = need; calmSince = 0; }
    else if (need < delayNow && ++calmSince > world.tickRate / 2) { delayNow--; calmSince = 0; }
    stats.interpDelay = delayNow;
    const target = newest - delayNow;
    // Relógio de desenho: anda 1 tick por tick e acelera/freia até 10% para seguir o alvo (sem pulos).
    // Só salta se estiver muito longe (entrada, aba dormindo).
    if (renderAt < 0 || Math.abs(target - renderAt) > delayNow * 3) renderAt = target;
    else renderAt += 1 + Math.max(-0.1, Math.min(0.1, (target - renderAt) * 0.05));
    // Sem snapshot novo (a rede segurou): continua a linha dos dois últimos por até `extrapolateTicks`, depois para.
    renderAt = Math.min(renderAt, newest + extrapolate);
    const extrapolating = renderAt > newest && ticks.length >= 2;
    stats.extrapolating = extrapolating ? 1 : 0;
    let a = ticks[0]!, b: number | undefined;
    if (extrapolating) { a = ticks.at(-2)!; b = newest; }
    else for (const t of ticks) { if (t <= renderAt) a = t; else { b = t; break; } }
    if (a > renderAt) return;
    const pa = posOf(a), pb = b !== undefined ? posOf(b) : null;
    const k = b !== undefined ? (renderAt - a) / (b - a) : 0; // > 1 extrapolando
    const now = positions(world);
    // O que existe no momento desenhado: no snapshot de antes, ou no último quando passa dele.
    const drawn = extrapolating ? pb! : pa;
    for (const [id, d] of drawn) {
      if (d.owner === player || d.present) continue;
      const cur = now.get(id);
      if (!cur) continue;
      const p = extrapolating ? pa.get(id) ?? d : d;
      const q = extrapolating ? d : pb?.get(id);
      // Teletransporte (respawn) entre os dois snapshots: não desliza pelo mapa, pula para o novo.
      const far = q ? Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) > (cur.m ? 2 : 48) : false;
      const at: { x: number; y: number; z: number } = !q ? { x: p.x, y: p.y, z: p.z } : far ? { ...(k < 0.5 ? p : q) } : { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k, z: p.z + (q.z - p.z) * k };
      // Saindo da extrapolação, o caminho real difere do chutado: a diferença some em ~5 ticks em vez de saltar.
      const was = drawnAt.get(id);
      if (wasExtrapolating && !extrapolating && was && !far) errs.set(id, { x: was.x - at.x, y: was.y - at.y, z: was.z - at.z });
      const e = errs.get(id);
      if (e) { at.x += e.x; at.y += e.y; at.z += e.z; e.x *= 0.7; e.y *= 0.7; e.z *= 0.7; if (Math.abs(e.x) + Math.abs(e.y) + Math.abs(e.z) < 0.01) errs.delete(id); }
      drawnAt.set(id, { x: at.x, y: at.y, z: at.z });
      world.visualOffsets.set(id, { x: at.x - cur.x, y: at.y - cur.y, z: at.z - cur.z });
      interpolated.add(id);
    }
    wasExtrapolating = extrapolating;
    for (const id of drawnAt.keys()) if (!drawn.has(id)) { drawnAt.delete(id); errs.delete(id); }
    // Entidade de outro jogador que a previsão já criou mas que ainda não existe no momento desenhado
    // (a bala que ele "vai" atirar): fica escondida até aparecer no passado, saindo do cano que você vê.
    world.visualHidden.clear();
    const def = NetOwnerDef();
    if (!def) return;
    for (const e of world.query(def)) {
      const net = e.read(def) as { player: string; view?: string };
      if (net.player === player) continue;
      if (net.view !== 'present') {
        if (!drawn.has(e.id)) { world.visualHidden.add(e.id); interpolated.add(e.id); }
        continue;
      }
      presentView(e.id, ticks, now);
    }
    for (const id of catchUp.keys()) if (!world.exists(id)) catchUp.delete(id);
  };

  // Projétil de outro jogador no presente de quem vê. Primeiro snapshot que o tem = onde ele apareceu
  // (o cano, no tick do servidor); dali o desenho alcança a posição prevista em linha reta.
  const presentView = (id: string, ticks: number[], now: ReturnType<typeof positions>) => {
    interpolated.add(id); // desenhado aqui, não pela suavização de correção
    let c = catchUp.get(id);
    if (!c) {
      const first = ticks.find((t) => posOf(t).has(id));
      if (first === undefined) { world.visualHidden.add(id); return; } // só a previsão acha que existe: espera o servidor
      const at = posOf(first).get(id)!;
      const cur = now.get(id);
      if (!cur) return;
      const n = Math.max(1, Math.min(MAX_CATCH_UP, world.frame - first));
      c = { off: { x: at.x - cur.x, y: at.y - cur.y, z: at.z - cur.z }, n, left: n };
      catchUp.set(id, c);
    }
    if (c.left <= 0) { world.visualOffsets.delete(id); return; }
    const k = c.left / c.n;
    world.visualOffsets.set(id, { x: c.off.x * k, y: c.off.y * k, z: c.off.z * k });
    c.left--;
  };

  const ownedBy = (id: string) => { const def = componentById('NetOwner'); return def && world.exists(id) && world.entity(id).has(def) ? (world.entity(id).read(def) as { player: string }).player : null; };

  // Posições antes e depois da reconciliação: a diferença vira deslocamento visual que some em ~0,1 s.
  const smooth = (before: ReturnType<typeof positions>) => {
    for (const [id, now] of positions(world)) {
      if (interpolated.has(id)) continue; // desenhada pela interpolação, não pela correção
      const was = before.get(id);
      if (!was) continue;
      const d = { x: was.x - now.x, y: was.y - now.y, z: was.z - now.z };
      const len = Math.hypot(d.x, d.y, d.z);
      if (len < (now.m ? 0.001 : 0.05) || len > (now.m ? opts.smoothMax?.m ?? NET_DEFAULTS.teleport.m : opts.smoothMax?.px ?? NET_DEFAULTS.teleport.px)) continue;
      const o = world.visualOffsets.get(id) ?? { x: 0, y: 0, z: 0 };
      world.visualOffsets.set(id, { x: o.x + d.x, y: o.y + d.y, z: o.z + d.z });
      stats.corrections++;
      if (ownedBy(id) === player) stats.ownCorrections++; // suas entidades (NetOwner): a previsão errou (ex.: levou tiro e knockback)
    }
  };

  const reconcile = (snap: NonNullable<typeof latest>) => {
    const now = world.frame;
    const before = positions(world);
    const live = world.input.live(player!); // teclas apertadas desde o último tick: não podem se perder na re-simulação
    for (const t of predicted.keys()) if (t <= snap.tick) predicted.delete(t);
    world.restoreNetState(snap.state, { keepLiveInput: [player!] });
    if (holdRemote) for (const p of Object.keys(snap.state.inputs.current)) if (p !== player) world.input.restoreLive({ values: {}, taps: [] }, p);
    for (const t of [...history.keys()]) if (t < snap.tick - 1) { history.delete(t); claims.delete(t); keyedClaims.delete(t); } // o servidor já tem esses
    resimulating = true;
    try {
      for (let t = snap.tick; t < now; t++) {
        // O input do tick inteiro, do zero: ação que não estava na amostra é neutra (não herda o que está apertado agora).
        world.input.restoreLive({ values: history.get(t) ?? {}, taps: [] }, player!);
        step();
        stats.resimTicks++;
      }
    } finally { resimulating = false; }
    world.input.restoreLive(live, player!);
    smooth(before);
    world.addRemoteEvents(pendingEvents.splice(0));
  };

  return {
    tick() {
      if (rejected) return;
      if (ticks++ % 60 === 0) link.send({ t: 'ping', id: now() }, { reliable: false }); // ~1 por segundo
      for (const raw of link.receive()) {
        const m = raw as ServerMessage;
        if (m.t === 'pong') {
          const rtt = now() - m.id;
          stats.jitter = stats.rtt ? stats.jitter * 0.8 + Math.abs(rtt - stats.rtt) * 0.2 : 0;
          stats.rtt = stats.rtt ? stats.rtt * 0.8 + rtt * 0.2 : rtt;
          stats.lateInputs = m.late;
        } else if (m.t === 'welcome') { player = m.player; token = m.token; world.localPlayer = m.player; }
        else if (m.t === 'reject') rejected = { code: m.code, message: m.message };
        else if (m.t === 'snapshot') {
          const at = now();
          if (lastSnapAt >= 0) { const gap = at - lastSnapAt; gaps.push([at, gap]); if (gap > 150) stats.stalls++; }
          lastSnapAt = at;
          while (gaps.length && gaps[0]![0] < at - 2000) gaps.shift();
          stats.gapMs = Math.round(Math.max(0, ...gaps.filter(([w]) => w >= at - 1000).map(([, g]) => g)));
          // De todo snapshot, mesmo os que vamos pular; sem repetir os já entregues (no canal sem garantia o servidor reenvia desde o último confirmado).
          if (m.tick > eventsThrough) { pendingEvents.push(...(m.events ?? []).filter((e) => e.frame >= eventsThrough)); eventsThrough = m.tick; }
          // Estado inteiro: veio completo ou é a base confirmada + a diferença.
          let state = m.state;
          if (!state && m.delta) {
            const base = states.get(m.delta.base);
            if (!base) { snapAck = -1; continue; } // sem a base: pede o completo
            state = applyDelta(base, m.delta);
          }
          if (!state) continue;
          states.set(m.tick, state);
          if (lastSnapTick >= 0 && m.tick > lastSnapTick) { minSnapGap = Math.min(minSnapGap, m.tick - lastSnapTick); snapEvery = minSnapGap; }
          lastSnapTick = Math.max(lastSnapTick, m.tick);
          snapAck = Math.max(snapAck, m.tick);
          for (const t of states.keys()) if (t < m.tick - 180) { states.delete(t); statePositions.delete(t); }
          if (!latest || m.tick > latest.tick) { latest = { tick: m.tick, ack: m.ack, buffer: m.buffer, state }; stats.snapshots++; }
        }
      }
      if (rejected || !player) return;
      if (!ready) {
        if (!latest) return;
        // Primeiro estado: entra no tick do servidor e já corre à frente o bastante para o input chegar a tempo.
        world.restoreNetState(latest.state);
        ready = true;
        for (let i = 0; i < target + 1; i++) stepOnce();
        stats.lead = world.frame - latest.tick;
        latest = null;
        return;
      }
      let steps = 1;
      sinceAdjust++;
      if (debt > 0) { debt--; steps = 0; } // à frente demais: segura a simulação até a fila do servidor voltar ao alvo
      if (latest) {
        stats.buffer = latest.buffer;
        const before = world.frame;
        const guess = predicted.get(latest.tick);
        if (guess !== undefined && world.externalWrites === writesSeen && same(guess, latest.state, tolerance)) {
          // A previsão acertou este snapshot: o estado de agora já é o que a re-simulação daria.
          stats.skipped++;
          for (const t of predicted.keys()) if (t <= latest.tick) predicted.delete(t);
          for (const t of [...history.keys()]) if (t < latest.tick - 1) { history.delete(t); claims.delete(t); keyedClaims.delete(t); }
          world.addRemoteEvents(pendingEvents.splice(0));
        } else reconcile(latest);
        writesSeen = world.externalWrites;
        // Cliente parado (aba dormindo) fica atrás do snapshot: a reconciliação já o põe no tick do servidor.
        const skipped = Math.max(0, world.frame - before);
        // Adiantamento pela fila de input no servidor, olhando ~1 s de snapshots: o jitter da internet faz a fila
        // oscilar, e ajustar a cada snapshot (0 ou 2 ticks num frame) aparecia como tranco ~3×/s. Só muda quando
        // a rede mudou: muito atrás (entrada, pico) corrige de uma vez; atrasando de verdade → +1; sobrando → −1.
        // Só vale a leitura de um snapshot em que o servidor já viu input mandado depois do último ajuste
        // (último input recebido = tick + buffer). Os que estavam no caminho ainda dizem "atrasado": contar
        // com eles fazia o salto se repetir e passar muito do ponto (fila de 110 ticks = 2 s à frente).
        if (latest.tick + latest.buffer >= waitFor && debt === 0) {
          buffers.push(latest.buffer);
          if (buffers.length > 20) buffers.shift();
          const min = Math.min(...buffers);
          const mean = buffers.reduce((a, b) => a + b, 0) / buffers.length;
          let adjust = 0;
          if (latest.buffer < -1) adjust = target - latest.buffer;
          else if (latest.buffer > target + 8) adjust = target - latest.buffer;
          else if ((min < 0 && sinceAdjust >= 30) || (mean < target - 1 && sinceAdjust >= 60)) adjust = 1;
          else if (buffers.length >= 20 && min > target + 1 && sinceAdjust >= 60) adjust = -1;
          if (adjust > 0) steps += Math.max(0, adjust - skipped); // o que a reconciliação já avançou não conta de novo
          else if (adjust < 0) { debt = -adjust - steps; steps = 0; }
          if (adjust) { sinceAdjust = 0; buffers.length = 0; stats.adjustments++; waitFor = world.frame; }
        }
        stats.lead = world.frame - latest.tick;
        latest = null;
      }
      for (let i = 0; i < steps; i++) stepOnce();
      // Correção visual some em ~0,3 s (×0,88 por tick a 60 Hz; 0,82 deixava o inimigo dando trancos ao virar), com ou sem tela: a mira (raycast com `by`) usa a posição da tela.
      for (const [id, o] of world.visualOffsets) { if (interpolated.has(id)) continue; o.x *= SMOOTH; o.y *= SMOOTH; o.z *= SMOOTH; if (Math.abs(o.x) + Math.abs(o.y) + Math.abs(o.z) < 0.01) world.visualOffsets.delete(id); }
      interpolate();
    },
    input: {
      set: (action, value) => { if (player) world.input.set(action, value, player); else pending.push([action, value]); },
      press: (action) => { if (player) world.input.press(action, player); else pending.push([action, 'press']); },
    },
    get player() { return player; },
    get token() { return token; },
    get ready() { return ready; },
    get rejected() { return rejected; },
    stats,
  };
}

/** Dois estados iguais a menos de `tol` nos números; objeto vazio = ausente (o servidor omite input vazio). */
function same(a: unknown, b: unknown, tol: number): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= tol;
  const empty = (v: unknown) => v === undefined || (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 0);
  if (empty(a) && empty(b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => same(x, (b as unknown[])[i], tol));
  const ka = Object.keys(a).filter((k) => !empty((a as Record<string, unknown>)[k]) || (a as Record<string, unknown>)[k] === null);
  const kb = Object.keys(b).filter((k) => !empty((b as Record<string, unknown>)[k]) || (b as Record<string, unknown>)[k] === null);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], tol));
}
