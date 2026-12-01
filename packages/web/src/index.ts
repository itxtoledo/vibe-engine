/**
 * Runtime de browser: loop com tick fixo (acumulador), teclado → ações e
 * render por frame. O world só avança por `step`, como no headless; o browser
 * só decide quando chamar.
 */
import type { InputValue, World } from '@vibe-engine/core';
import { actionsFromKeys, isTyping, pointerAim } from './keyboard.ts';

export { actionsFromKeys, isTyping, pointerAim } from './keyboard.ts';
export { createAudioPlayer } from './audio.ts';
export { distanceGain, spatial2D, toWebAudio, SPATIAL_DEFAULTS } from './spatial.ts';
export type { AudioListenerState, SpatialOptions } from './spatial.ts';
export { createUiOverlay } from './ui.ts';
export type { UiOverlayOptions } from './ui.ts';
export { themeCss, mergeTheme, DEFAULT_THEME } from './ui-theme.ts';
export { indexedDbSaveStore } from './save-store.ts';
export { bootGame, type BootOptions } from './boot.ts';
export type { UiOverlay } from './ui.ts';
export type { AudioPlayer } from './audio.ts';
import type { AudioPlayer } from './audio.ts';
import type { AudioListenerState } from './spatial.ts';

export interface WebRenderer {
  /** `alpha`: fração do próximo tick já decorrida (0..1), para interpolar. */
  render(world: World, alpha?: number): void;
  /** Chamado antes de cada tick (o renderer guarda o estado anterior para interpolar). */
  beforeTick?(world: World): void;
  /** Coordenadas da janela (`clientX/Y`) → mundo. Necessário para bindings `pointer`. */
  screenToWorld?(clientX: number, clientY: number): { x: number; y: number };
  /** Ouvinte do áudio posicional: a câmera do último frame desenhado (null = sem câmera). */
  listener?(): AudioListenerState | null;
}

export interface RunningGame {
  stop(): void;
}

/** Ticks no máximo por frame: depois de uma aba em segundo plano, não tenta "recuperar" segundos de uma vez. */
const MAX_CATCH_UP = 5;

export function startGame(world: World, opts: {
  renderer?: WebRenderer; audio?: AudioPlayer; keyboard?: boolean; onError?: (err: Error) => void; expose?: boolean;
  /** Um tick do relógio fixo. Padrão `world.step(1)`; o cliente de rede passa `() => client.tick()`. */
  step?: () => void;
} = {}): RunningGame {
  const keys = new Set<string>();
  const last = new Map<string, string>();
  const downAt = new Map<string, number>(); // tick em que cada botão foi apertado
  const syncKeys = () => {
    const map = world.inputMap;
    if (!map) return;
    for (const [action, value] of Object.entries(actionsFromKeys(map, keys))) {
      const key = JSON.stringify(value);
      if (last.get(action) === key) continue;
      last.set(action, key);
      // Toque mais rápido que um tick (clique, tecla batida): vira `press`, que garante um tick apertado.
      if (value === false && downAt.get(action) === world.frame) world.input.press(action, world.localPlayer);
      else world.input.set(action, value as InputValue, world.localPlayer);
      if (value === true) downAt.set(action, world.frame);
    }
  };
  const down = (e: KeyboardEvent) => {
    if (isTyping(e.target)) { if (keys.size) { keys.clear(); syncKeys(); } return; } // digitando num campo: nada vira ação (e solta o que estava apertado)
    if (!e.repeat) { keys.add(e.code); syncKeys(); }
  };
  const unlock = () => opts.audio?.unlock(); // na captura: vale até para teclas e cliques que a UI consome
  const up = (e: KeyboardEvent) => { keys.delete(e.code); syncKeys(); };
  const blur = () => { keys.clear(); syncKeys(); }; // trocar de aba solta tudo
  const BUTTONS = ['left', 'middle', 'right'];
  const mouseDown = (e: MouseEvent) => { keys.add(`Mouse:${BUTTONS[e.button]}`); syncKeys(); };
  const mouseUp = (e: MouseEvent) => { keys.delete(`Mouse:${BUTTONS[e.button]}`); syncKeys(); };
  // Botão direito ligado a uma ação (ex.: faca): sem o menu do browser por cima do jogo.
  const usesRight = Object.values(world.inputMap?.actions ?? {}).some((s) => (s as { mouse?: string[] }).mouse?.includes('right'));
  const noMenu = (e: MouseEvent) => e.preventDefault();
  let pointer: { x: number; y: number } | null = null;
  const move = (e: PointerEvent) => { pointer = { x: e.clientX, y: e.clientY }; };
  // `pointer: { from: 'player' }` num vector2: direção da entidade até o mouse, recalculada todo frame.
  const aims = Object.entries(world.inputMap?.actions ?? {}).filter(([, s]) => s.type === 'vector2' && (s.pointer as { from?: string } | undefined)?.from)
    .map(([action, s]) => ({ action, from: (s.pointer as { from: string }).from }));
  const syncPointer = () => {
    if (!pointer || !opts.renderer?.screenToWorld) return;
    const target = opts.renderer.screenToWorld(pointer.x, pointer.y);
    for (const { action, from } of aims) {
      const id = from.replaceAll('{local}', world.localPlayer); // `pointer: { from: 'avatar-{local}' }` em multiplayer
      const at = world.exists(id) ? world.observe({ entityIds: [id] }).entities[id]?.Transform2D as { x: number; y: number } | undefined : undefined;
      if (!at) continue;
      const value = pointerAim(at, target);
      const key = JSON.stringify(value);
      if (last.get(action) === key) continue;
      last.set(action, key);
      world.input.set(action, value, world.localPlayer);
    }
  };
  if (opts.keyboard !== false) {
    addEventListener('keydown', down);
    addEventListener('keyup', up);
    addEventListener('blur', blur);
    addEventListener('mousedown', mouseDown);
    addEventListener('mouseup', mouseUp);
    if (usesRight) addEventListener('contextmenu', noMenu);
    addEventListener('pointermove', move);
    addEventListener('pointerdown', unlock, { capture: true });
    addEventListener('keydown', unlock, { capture: true });
  }
  // Para agentes e debug no console: window.__vibe.world.observe()
  if (opts.expose) (globalThis as any).__vibe = { world };

  let raf = 0;
  let acc = 0;
  let prev = performance.now();
  let running = true;
  const frame = (now: number) => {
    if (!running) return;
    acc = Math.min(acc + (now - prev) / 1000, MAX_CATCH_UP * world.dt);
    prev = now;
    try {
      syncPointer();
      while (acc >= world.dt) {
        opts.renderer?.beforeTick?.(world);
        if (opts.step) opts.step(); else world.step(1);
        acc -= world.dt;
      }
      opts.renderer?.render(world, acc / world.dt);
      opts.audio?.update(world, opts.renderer?.listener?.());
    } catch (err) {
      running = false;
      (opts.onError ?? showError)(err as Error);
      return;
    }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);

  return {
    stop() {
      running = false;
      cancelAnimationFrame(raf);
      removeEventListener('keydown', down);
      removeEventListener('keyup', up);
      removeEventListener('blur', blur);
      removeEventListener('mousedown', mouseDown);
      removeEventListener('mouseup', mouseUp);
    removeEventListener('contextmenu', noMenu);
      removeEventListener('pointermove', move);
      removeEventListener('pointerdown', unlock, { capture: true });
      removeEventListener('keydown', unlock, { capture: true });
    },
  };
}

/** Erro visível na página, sóbrio, com a mensagem completa (o world está envenenado: parar é o certo). */
function showError(err: Error): void {
  console.error(err);
  const box = document.createElement('pre');
  box.textContent = `vibe-engine: o jogo parou.\n\n${err instanceof Error ? err.message : String(err)}`;
  box.setAttribute('role', 'alert');
  box.style.cssText = 'position:fixed;inset:auto 12px 12px 12px;margin:0;padding:12px;background:#fff;color:#1a1a1a;border:1px solid #1a1a1a;font:12px ui-monospace,monospace;white-space:pre-wrap;z-index:9999';
  document.body.appendChild(box);
}
export { createDebugPanel } from './debug.ts';
export { fitScale, fitToWindow } from './fit.ts';
