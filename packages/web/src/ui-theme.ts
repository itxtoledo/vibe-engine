/**
 * Tema da UI → CSS (#134). Puro (sem DOM): o overlay põe o resultado num <style>.
 * Cada estilo vira uma classe `.vibe-s-<nome>`; estados viram seletores com a
 * mesma especificidade (`:where`), então vale a ordem: base, hover, focused,
 * pressed, disabled.
 */
import { UI_STATES, type SpriteSheetMeta, type UiStyleProps, type UiStyleSpec, type UiTheme } from '@vibe-engine/core';

/** O visual padrão da engine: monocromático e sóbrio. O tema do jogo mescla por cima. */
export const DEFAULT_THEME: Required<Pick<UiTheme, 'font' | 'color'>> & { styles: Record<string, UiStyleSpec> } = {
  font: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  color: '#1a1a1a',
  styles: {
    text: { size: 16 },
    button: {
      size: 16, padding: '6px 18px', minWidth: 180, background: '#f4f4f2', color: '#1a1a1a', border: '1px solid #1a1a1a', transition: 90,
      hover: { background: '#e4e4e0' }, focused: { background: '#1a1a1a', color: '#f4f4f2' }, pressed: { scale: 0.97 }, disabled: { opacity: 0.4 },
    },
    input: {
      size: 16, padding: '6px 10px', minWidth: 180, background: '#ffffff', color: '#1a1a1a', border: '1px solid #1a1a1a', transition: 90,
      focused: { shadow: 'inset 0 0 0 1px #1a1a1a' }, disabled: { opacity: 0.4 },
    },
    panel: { background: '#f4f4f2e6', padding: 18 },
  },
};

export interface ThemeAssets {
  fonts?: Record<string, string>;
  images?: Record<string, string>;
  meta?: Record<string, SpriteSheetMeta>;
}

/** Família CSS registrada para a fonte-asset `id`. */
export const fontFamily = (id: string) => `vibe-font-${id.replace(/[^a-z0-9]/gi, '-')}`;

/** Tema do jogo mesclado no padrão: estilos de mesmo nome somam propriedades (e estados). */
export function mergeTheme(theme: UiTheme = {}): typeof DEFAULT_THEME {
  const styles: Record<string, UiStyleSpec> = { ...DEFAULT_THEME.styles };
  for (const [name, spec] of Object.entries(theme.styles ?? {})) {
    // Skin no lugar do fundo e da borda padrão, em todos os estados (senão a cor aparece nos cantos da imagem).
    const base = spec.skin ? withoutFill(styles[name] ?? {}) : (styles[name] ?? {});
    const merged: UiStyleSpec = { ...base, ...spec };
    for (const s of UI_STATES) if (base[s] || spec[s]) merged[s] = { ...base[s], ...spec[s] };
    styles[name] = merged;
  }
  return { font: theme.font ?? DEFAULT_THEME.font, color: theme.color ?? DEFAULT_THEME.color, styles };
}

function withoutFill(spec: UiStyleSpec): UiStyleSpec {
  const strip = ({ background: _b, border: _r, ...rest }: UiStyleProps) => rest;
  const out: UiStyleSpec = strip(spec);
  for (const s of UI_STATES) if (spec[s]) out[s] = strip(spec[s]);
  return out;
}

const resolveFont = (font: string, a: ThemeAssets) => (a.fonts?.[font] ? `"${fontFamily(font)}", ${DEFAULT_THEME.font}` : font);

function declarations(p: UiStyleProps, a: ThemeAssets): string {
  const d: string[] = [];
  const px = (n: number) => `${n}px`;
  if (p.font) d.push(`font-family:${resolveFont(p.font, a)}`);
  if (p.size !== undefined) d.push(`font-size:${px(p.size)}`);
  if (p.weight !== undefined) d.push(`font-weight:${p.weight}`);
  if (p.color !== undefined) d.push(`color:${p.color}`);
  if (p.background !== undefined) d.push(`background:${p.background}`);
  if (p.border !== undefined) d.push(`border:${p.border}`);
  if (p.radius !== undefined) d.push(`border-radius:${px(p.radius)}`);
  if (p.padding !== undefined) d.push(`padding:${typeof p.padding === 'number' ? px(p.padding) : p.padding}`);
  if (p.shadow !== undefined) d.push(`box-shadow:${p.shadow}`);
  if (p.opacity !== undefined) d.push(`opacity:${p.opacity}`);
  if (p.minWidth !== undefined) d.push(`min-width:${px(p.minWidth)}`);
  if (p.letterSpacing !== undefined) d.push(`letter-spacing:${px(p.letterSpacing)}`);
  if (p.uppercase !== undefined) d.push(`text-transform:${p.uppercase ? 'uppercase' : 'none'}`);
  if (p.textAlign !== undefined) d.push(`text-align:${p.textAlign}`);
  if (p.scale !== undefined) d.push(`scale:${p.scale}`);
  if (p.transition !== undefined) d.push(`transition:${['background-color', 'color', 'border-color', 'box-shadow', 'opacity', 'scale'].map((x) => `${x} ${p.transition}ms ease-out`).join(',')}`);
  if (p.enter) d.push(`animation:vibe-${p.enter} 180ms ease-out`);
  if (p.skin) {
    const url = a.images?.[p.skin];
    const slice = a.meta?.[p.skin]?.slice;
    if (url && slice !== undefined) {
      const [t, r, b, l] = typeof slice === 'number' ? [slice, slice, slice, slice] : slice;
      const s = p.skinScale ?? 1;
      const w = [t, r, b, l].map((n) => px(n * s)).join(' ');
      d.push('border-style:solid', 'border-color:transparent', `border-width:${w}`, `border-image:url("${url}") ${t} ${r} ${b} ${l} fill / ${w} stretch`);
      if (Number.isInteger(s) && s >= 2) d.push('image-rendering:pixelated'); // pixel art ampliada; arte lisa (escala 1 ou fracionária) fica suave
      if (p.background === undefined) d.push('background:transparent');
    }
  }
  return d.join(';');
}

const STATE_SELECTOR: Record<(typeof UI_STATES)[number], string> = {
  hover: ':where(:hover:not(:disabled,[data-disabled]))',
  focused: ':where([data-focused])',
  pressed: ':where(:active:not(:disabled,[data-disabled]))',
  disabled: ':where(:disabled,[data-disabled])',
};

/** CSS do tema inteiro (já mesclado com o padrão). */
export function themeCss(theme: UiTheme, assets: ThemeAssets = {}): string {
  const th = mergeTheme(theme);
  const out = [
    `.vibe-ui{font-family:${resolveFont(th.font, assets)};color:${th.color}}`,
    '.vibe-ui button{pointer-events:auto;font:inherit;color:inherit;cursor:pointer;white-space:pre}',
    '.vibe-ui button:disabled{cursor:default}',
    '.vibe-ui input{pointer-events:auto;font:inherit;color:inherit;outline:none;box-sizing:border-box}',
    '.vibe-ui input::placeholder{color:inherit;opacity:.45}',
    '.vibe-ui div:empty:not([data-image]){display:none}', // texto vazio não mostra o fundo/skin do estilo
    '@keyframes vibe-fade{from{opacity:0}}',
    '@keyframes vibe-pop{from{opacity:0;scale:.92}}',
    '@keyframes vibe-rise{from{opacity:0;translate:0 10px}}',
  ];
  for (const [name, spec] of Object.entries(th.styles)) {
    const sel = `.vibe-ui .vibe-s-${name}`;
    out.push(`${sel}{${declarations(spec, assets)}}`);
    for (const s of ['hover', 'focused', 'pressed', 'disabled'] as const) {
      const d = spec[s] && declarations({ ...(spec.skinScale ? { skinScale: spec.skinScale } : {}), ...spec[s] }, assets); // skin do estado herda a escala
      if (d) out.push(`${sel}${STATE_SELECTOR[s]}{${d}}`);
    }
  }
  return out.join('\n');
}
