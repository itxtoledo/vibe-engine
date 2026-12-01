/**
 * Rótulos no mundo como texto DOM por cima do canvas: nítidos em qualquer
 * zoom (pixel art inclusive) e na fonte do tema da UI (a camada tem a classe
 * `vibe-ui`, então o CSS do tema vale). Só lê o que o renderer manda.
 */
export interface LabelLook { text: string; size: number; color: string; background: string | null; owner: string }

export function createLabelLayer(parent: HTMLElement, canvas: HTMLCanvasElement, width: number) {
  const root = document.createElement('div');
  root.className = 'vibe-ui vibe-labels';
  root.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;overflow:hidden';
  parent.style.position ||= 'relative';
  parent.appendChild(root);
  const nodes = new Map<string, HTMLDivElement>();
  let seen = new Set<string>();
  let k = 1;
  return {
    /** Começo do frame: a camada cobre o canvas. */
    begin() {
      Object.assign(root.style, { left: `${canvas.offsetLeft}px`, top: `${canvas.offsetTop}px`, width: `${canvas.clientWidth}px`, height: `${canvas.clientHeight}px` });
      k = canvas.clientWidth / width || 1;
      seen = new Set();
    },
    /** `x`, `y`: ponto de baixo do texto, em pixels lógicos do canvas. `own`: rótulo do jogador local (cores trocadas). */
    draw(id: string, l: LabelLook, x: number, y: number, own: boolean, alpha = 1) {
      seen.add(id);
      let el = nodes.get(id);
      if (!el) {
        el = document.createElement('div');
        el.style.cssText = 'position:absolute;left:0;top:0;white-space:pre;line-height:1.2;padding:0 3px';
        root.appendChild(el);
        nodes.set(id, el);
      }
      if (el.textContent !== l.text) el.textContent = l.text;
      Object.assign(el.style, {
        fontSize: `${l.size}px`,
        color: own ? (l.background ?? '#f4f4f2') : l.color,
        background: own ? l.color : (l.background ?? 'transparent'),
        opacity: String(alpha),
        transform: `translate(${Math.round(x * k)}px, ${Math.round(y * k)}px) translate(-50%, -100%)`,
      });
    },
    /** Fim do frame: some quem não foi desenhado. */
    end() { for (const [id, el] of nodes) if (!seen.has(id)) { el.remove(); nodes.delete(id); } },
    destroy() { root.remove(); },
  };
}
