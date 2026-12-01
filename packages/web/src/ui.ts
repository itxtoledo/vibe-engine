/**
 * Overlay DOM da UI do jogo: desenha as entidades `Ui*` por cima do canvas.
 * Só lê o estado; clique e teclado viram `world.ui.click/navigate/confirm`
 * (o mesmo caminho de testes e agentes). Botões são <button> de verdade; campos
 * (`UiInput`) são <input>, e o texto digitado vai para o estado por `world.ui.type`.
 */
import { UiAnchor, UiButton, UiFocus, UiFocused, UiImage, UiInput, UiStack, UiStyle, UiText, sheetFrameRect, uiScope, uiVisible, type SpriteSheetMeta, type UiTheme, type World } from '@vibe-engine/core';
import { fontFamily, mergeTheme, themeCss } from './ui-theme.ts';
import { isTyping } from './keyboard.ts';

export interface UiOverlay {
  render(world: World): void;
  destroy(): void;
}

const CORNERS: Record<string, [string, string, string]> = {
  // [left|right|center, top|bottom|middle, transform]
  'top-left': ['left', 'top', ''], top: ['center', 'top', 'translateX(-50%)'], 'top-right': ['right', 'top', ''],
  left: ['left', 'middle', 'translateY(-50%)'], center: ['center', 'middle', 'translate(-50%, -50%)'], right: ['right', 'middle', 'translateY(-50%)'],
  'bottom-left': ['left', 'bottom', ''], bottom: ['center', 'bottom', 'translateX(-50%)'], 'bottom-right': ['right', 'bottom', ''],
};

export interface UiOverlayOptions {
  parent: HTMLElement;
  world: World;
  /** Imagens: id → URL (UiImage e skins). */
  assets?: Record<string, string>;
  meta?: Record<string, SpriteSheetMeta>;
  /** Fontes: id → URL (`assets/fonts/*.woff2|ttf`). */
  fonts?: Record<string, string>;
  /** `ui` do `vibe.config.ts`. */
  theme?: UiTheme;
}

export function createUiOverlay(opts: UiOverlayOptions): UiOverlay {
  const root = document.createElement('div');
  root.className = 'vibe-ui';
  root.style.cssText = 'position:absolute;inset:0;pointer-events:none';
  const sheet = document.createElement('style');
  sheet.textContent = themeCss(opts.theme ?? {}, { images: opts.assets ?? {}, meta: opts.meta ?? {}, fonts: opts.fonts ?? {} });
  root.appendChild(sheet);
  opts.parent.style.position ||= 'relative';
  opts.parent.appendChild(root);
  for (const [id, url] of Object.entries(opts.fonts ?? {})) {
    const face = new FontFace(fontFamily(id), `url(${url})`);
    document.fonts.add(face);
    face.load().catch((err: Error) => console.warn(`[vibe] font '${id}' failed to load: ${err.message}`));
  }
  const styles = new Set(Object.keys(mergeTheme(opts.theme).styles));
  const warned = new Set<string>();
  const nodes = new Map<string, { el: HTMLElement; key: string }>();
  const sizes = new Map<string, { w: number; h: number }>();
  for (const [id, url] of Object.entries(opts.assets ?? {})) {
    const img = new Image();
    img.onload = () => sizes.set(id, { w: img.naturalWidth, h: img.naturalHeight });
    img.src = url;
  }

  // Teclado: com um painel de foco aberto, setas/WASD navegam e Enter/Espaço confirmam (o jogo não recebe essas teclas).
  const keys = (e: KeyboardEvent) => {
    if (isTyping(e.target) || !uiScope(opts.world).trap) return; // num campo, as teclas são do campo (ver `field`)
    const dir = { ArrowUp: 'prev', KeyW: 'prev', ArrowLeft: 'prev', KeyA: 'prev', ArrowDown: 'next', KeyS: 'next', ArrowRight: 'next', KeyD: 'next' }[e.code] as 'prev' | 'next' | undefined;
    if (dir) opts.world.ui.navigate(dir);
    else if (e.code === 'Enter' || e.code === 'Space') { if (!e.repeat) opts.world.ui.confirm(); }
    else return;
    e.preventDefault();
    e.stopPropagation(); // o jogo (listeners na fase de bolha) não recebe; quem escuta na captura (desbloqueio de áudio) sim
  };
  addEventListener('keydown', keys, { capture: true });

  // Campo de texto: digitar vai para o estado; Enter envia; setas/Tab navegam; Esc solta o foco. Nenhuma tecla chega ao jogo.
  const field = (el: HTMLInputElement, id: string) => {
    el.type = 'text';
    el.autocomplete = 'off';
    el.spellcheck = false;
    el.addEventListener('input', () => { if (opts.world.exists(id)) opts.world.ui.type(id, el.value); });
    el.addEventListener('focus', () => { if (opts.world.exists(id) && opts.world.ui.focused() !== id) opts.world.ui.focus(id); });
    el.addEventListener('mousedown', (ev) => ev.stopPropagation()); // clique no campo não vira tiro
    el.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      const dir = { ArrowUp: 'prev', ArrowDown: 'next', Tab: ev.shiftKey ? 'prev' : 'next' }[ev.code] as 'prev' | 'next' | undefined;
      if (ev.code === 'Enter') { if (!ev.repeat && opts.world.exists(id)) opts.world.ui.submit(id); }
      else if (ev.code === 'Escape') el.blur();
      else if (dir) opts.world.ui.navigate(dir);
      else return;
      ev.preventDefault();
    });
  };
  let lastFocused: string | null = null;

  const element = (world: World, id: string): { el: HTMLElement; key: string } => {
    const e = world.entity(id);
    const key = e.has(UiButton) ? 'button' : e.has(UiInput) ? 'input' : e.has(UiImage) ? 'image' : 'div';
    let n = nodes.get(id);
    if (!n || n.key !== key) {
      n?.el.remove();
      const el = document.createElement(key === 'button' ? 'button' : key === 'input' ? 'input' : 'div');
      if (key === 'input') field(el as HTMLInputElement, id);
      el.dataset.ui = id;
      if (key === 'image') el.dataset.image = '';
      if (key === 'button') {
        el.addEventListener('click', (ev) => { ev.preventDefault(); if (world.exists(id)) opts.world.ui.click(id); });
        el.addEventListener('mousedown', (ev) => ev.stopPropagation()); // clique no menu não vira tiro
      }
      n = { el, key };
      nodes.set(id, n);
    }
    return n;
  };

  return {
    render(world) {
      const ui = world.query().filter((e) => e.has(UiAnchor) || e.has(UiStack) || e.has(UiText) || e.has(UiButton) || e.has(UiInput) || e.has(UiImage) || e.has(UiFocus));
      const ids = new Set(ui.map((e) => e.id));
      for (const [id, n] of nodes) if (!ids.has(id)) { n.el.remove(); nodes.delete(id); }
      for (const e of ui) {
        const { el } = element(world, e.id);
        const parentId = e.id.includes('/') ? e.id.slice(0, e.id.lastIndexOf('/')) : null;
        const parent = parentId && ids.has(parentId) ? element(world, parentId).el : root;
        if (el.parentElement !== parent) parent.appendChild(el);
        el.style.display = uiVisible(world, e.id) ? '' : 'none';
        const use = e.has(UiStyle) ? e.read(UiStyle).use.split(/\s+/).filter(Boolean) : [];
        for (const name of use) if (!styles.has(name) && !warned.has(name)) { warned.add(name); console.warn(`[vibe] ${e.id}: style '${name}' is not in ui.styles of vibe.config.ts`); }
        const className = [e.has(UiButton) ? 'button' : e.has(UiInput) ? 'input' : e.has(UiText) ? 'text' : '', ...use].filter(Boolean).map((n) => `vibe-s-${n}`).join(' ');
        if (el.className !== className) el.className = className;

        if (e.has(UiAnchor) && parent === root) {
          const a = e.read(UiAnchor);
          const [h, v, transform] = CORNERS[a.corner]!;
          Object.assign(el.style, { position: 'absolute', left: '', right: '', top: '', bottom: '', transform });
          if (h === 'center') el.style.left = `calc(50% + ${a.offset.x}px)`; else el.style[h as 'left'] = `${a.margin + (h === 'left' ? a.offset.x : -a.offset.x)}px`;
          if (v === 'middle') el.style.top = `calc(50% + ${a.offset.y}px)`; else el.style[v as 'top'] = `${a.margin + (v === 'top' ? a.offset.y : -a.offset.y)}px`;
        }
        if (e.has(UiStack)) {
          const s = e.read(UiStack);
          Object.assign(el.style, { display: el.style.display === 'none' ? 'none' : 'flex', flexDirection: s.direction, gap: `${s.gap}px`, alignItems: { center: 'center', start: 'flex-start', end: 'flex-end', stretch: 'stretch' }[s.align], background: s.background, padding: s.padding ? `${s.padding}px` : '' });
        }
        if (e.has(UiText) && !e.has(UiButton)) {
          const t = e.read(UiText);
          if (el.textContent !== t.text) el.textContent = t.text;
          Object.assign(el.style, { fontSize: t.size ? `${t.size}px` : '', color: t.color ?? '', whiteSpace: 'pre' });
        }
        if (e.has(UiButton)) {
          const b = e.read(UiButton);
          if (el.textContent !== b.label) el.textContent = b.label;
          (el as HTMLButtonElement).disabled = b.disabled;
          el.toggleAttribute('data-focused', e.has(UiFocused));
        }
        if (e.has(UiInput)) {
          const f = e.read(UiInput);
          const input = el as HTMLInputElement;
          // Com o campo em uso, quem manda no texto é quem digita (o estado chega um tick depois).
          if (document.activeElement !== input && input.value !== f.value) input.value = f.value;
          if (input.placeholder !== f.placeholder) input.placeholder = f.placeholder;
          if (input.maxLength !== f.maxLength) input.maxLength = f.maxLength;
          input.disabled = f.disabled;
          input.toggleAttribute('data-focused', e.has(UiFocused));
        }
        if (e.has(UiImage)) {
          const img = e.read(UiImage);
          const url = opts.assets?.[img.asset];
          const size = sizes.get(img.asset);
          const meta = opts.meta?.[img.asset];
          const frame = meta && size ? sheetFrameRect(meta, size.w, img.frame) : null;
          const w = img.width || frame?.width || size?.w || 0;
          const h = img.height || frame?.height || size?.h || 0;
          const scale = frame ? w / frame.width : 1;
          Object.assign(el.style, {
            width: `${w}px`, height: `${h}px`, imageRendering: 'pixelated', backgroundRepeat: 'no-repeat',
            backgroundImage: url ? `url(${url})` : '',
            backgroundSize: frame && size ? `${size.w * scale}px ${size.h * scale}px` : '100% 100%',
            backgroundPosition: frame ? `-${frame.x * scale}px -${frame.y * scale}px` : '0 0',
          });
        }
      }
      // O foco do DOM segue o do estado só quando ele muda (navegação): clicar num campo pede o foco pelo caminho inverso.
      const focused = world.query(UiFocused)[0]?.id ?? null;
      if (focused !== lastFocused) {
        const now = focused ? nodes.get(focused) : undefined;
        const before = lastFocused ? nodes.get(lastFocused) : undefined;
        if (now?.key === 'input') now.el.focus();
        else if (before?.key === 'input' && document.activeElement === before.el) before.el.blur();
        lastFocused = focused;
      }
      // Ordem de spawn dentro de cada pai. Só mexe no DOM se a ordem estiver errada:
      // reinserir um botão a cada frame cancela o clique (mousedown e mouseup em nós "diferentes").
      const byParent = new Map<Element, HTMLElement[]>();
      for (const e of ui) {
        const el = nodes.get(e.id)!.el;
        if (el.parentElement) byParent.set(el.parentElement, [...(byParent.get(el.parentElement) ?? []), el]);
      }
      for (const [parent, wanted] of byParent) {
        const actual = [...parent.children].filter((c) => wanted.includes(c as HTMLElement));
        if (actual.some((c, i) => c !== wanted[i])) for (const el of wanted) parent.appendChild(el);
      }
    },
    destroy() {
      removeEventListener('keydown', keys, { capture: true });
      root.remove();
    },
  };
}
