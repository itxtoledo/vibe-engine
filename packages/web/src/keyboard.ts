/**
 * Teclado e mouse → ações do mapa de input (RFC-001 §12). Pura: testável sem DOM.
 * Botões do mouse entram no conjunto como `Mouse:left`, `Mouse:right`, `Mouse:middle`.
 */
import type { InputDef, InputValue } from '@vibe-engine/core';

const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : []);

/** Valor de cada ação com binding de teclado, dado o conjunto de teclas apertadas (`KeyboardEvent.code`). */
export function actionsFromKeys(def: InputDef, keys: ReadonlySet<string>): Record<string, InputValue> {
  const out: Record<string, InputValue> = {};
  const any = (codes: unknown) => list(codes).some((c) => keys.has(c));
  for (const [name, spec] of Object.entries(def.actions)) {
    const kb = spec.keyboard as any;
    const mouse = list(spec.mouse).map((b) => `Mouse:${b}`);
    if (kb === undefined && mouse.length === 0) continue;
    switch (spec.type) {
      case 'button':
        out[name] = any(kb) || mouse.some((m) => keys.has(m));
        break;
      case 'axis':
        if (kb === undefined) break;
        out[name] = (any(kb.positive) ? 1 : 0) - (any(kb.negative) ? 1 : 0);
        break;
      case 'vector2':
        if (kb === undefined) break;
        out[name] = [(any(kb.right) ? 1 : 0) - (any(kb.left) ? 1 : 0), (any(kb.down) ? 1 : 0) - (any(kb.up) ? 1 : 0)];
        break;
      case 'number': {
        if (kb === undefined) break;
        // { Digit1: 0, Digit2: 1 }: a última tecla da lista que estiver apertada vence.
        const hit = Object.entries(kb as Record<string, number>).filter(([code]) => keys.has(code)).pop();
        if (hit) out[name] = hit[1];
        break;
      }
    }
  }
  return out;
}

/** O evento de teclado é de alguém digitando (campo de texto): o jogo não trata a tecla como ação. */
export function isTyping(target: unknown): boolean {
  const t = target as { tagName?: string; isContentEditable?: boolean } | null;
  return !!t && (t.isContentEditable === true || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
}

/**
 * Direção normalizada de `from` até o ponteiro, arredondada em 2 casas (a gravação
 * fica pequena e o jogo não depende de ruído do mouse). Ponteiro em cima de `from`: [0, 0].
 */
export function pointerAim(from: { x: number; y: number }, to: { x: number; y: number }): [number, number] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return [0, 0];
  return [Math.round((dx / len) * 100) / 100, Math.round((dy / len) * 100) / 100];
}
