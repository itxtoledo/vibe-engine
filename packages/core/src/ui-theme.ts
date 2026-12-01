/**
 * Tema da UI (#134): estilos nomeados, como classes CSS, em `vibe.config.ts`
 * (`ui.styles`). Botões usam `button`, campos `input` e textos `text` sozinhos; qualquer
 * elemento usa outros com `UiStyle({ use: 'panel' })`. Cada estilo tem
 * variantes por estado. Só visual: nada aqui entra na simulação.
 */

export interface UiStyleProps {
  /** Id de uma fonte em `assets/` (`'fonts/pixel'`) ou uma família CSS (`'Georgia, serif'`). */
  font?: string;
  size?: number;
  weight?: number | 'normal' | 'bold';
  color?: string;
  background?: string;
  /** CSS: `'2px solid #1a1a1a'`. */
  border?: string;
  radius?: number;
  /** Pixels (`12`) ou CSS (`'6px 18px'`). */
  padding?: number | string;
  /** CSS `box-shadow`. */
  shadow?: string;
  opacity?: number;
  minWidth?: number;
  letterSpacing?: number;
  uppercase?: boolean;
  textAlign?: 'left' | 'center' | 'right';
  /** Imagem em `assets/` com `slice` no `.meta.json`: desenhada em 9-slice, cantos sem esticar. */
  skin?: string;
  /** Escala da skin. Padrão 1. Inteira ≥ 2 desenha pixelado (pixel art); 1 ou fracionária, suave. */
  skinScale?: number;
  /** Escala do elemento (`pressed: { scale: 0.96 }`). */
  scale?: number;
  /** Animação ao aparecer. */
  enter?: 'fade' | 'pop' | 'rise';
  /** Duração das transições entre estados, em ms. */
  transition?: number;
}

export interface UiStyleSpec extends UiStyleProps {
  hover?: UiStyleProps;
  pressed?: UiStyleProps;
  focused?: UiStyleProps;
  disabled?: UiStyleProps;
}

export interface UiTheme {
  /** Fonte padrão de toda a UI (asset ou família CSS). */
  font?: string;
  /** Cor padrão do texto. */
  color?: string;
  /** Estilos por nome. `button`, `input` e `text` valem para todo botão, campo e texto (mesclados com o padrão da engine). */
  styles?: Record<string, UiStyleSpec>;
}

export const UI_STATES = ['hover', 'pressed', 'focused', 'disabled'] as const;

const PROPS: Record<keyof UiStyleProps, (v: unknown) => boolean> = {
  font: (v) => typeof v === 'string' && v !== '',
  size: (v) => typeof v === 'number' && v > 0,
  weight: (v) => v === 'normal' || v === 'bold' || (typeof v === 'number' && v >= 100 && v <= 900),
  color: (v) => typeof v === 'string',
  background: (v) => typeof v === 'string',
  border: (v) => typeof v === 'string',
  radius: (v) => typeof v === 'number' && v >= 0,
  padding: (v) => (typeof v === 'number' && v >= 0) || typeof v === 'string',
  shadow: (v) => typeof v === 'string',
  opacity: (v) => typeof v === 'number' && v >= 0 && v <= 1,
  minWidth: (v) => typeof v === 'number' && v >= 0,
  letterSpacing: (v) => typeof v === 'number',
  uppercase: (v) => typeof v === 'boolean',
  textAlign: (v) => v === 'left' || v === 'center' || v === 'right',
  skin: (v) => typeof v === 'string' && v !== '',
  skinScale: (v) => typeof v === 'number' && v > 0,
  scale: (v) => typeof v === 'number' && v > 0,
  enter: (v) => v === 'fade' || v === 'pop' || v === 'rise',
  transition: (v) => typeof v === 'number' && v >= 0,
};

/** Problema no tema (chave desconhecida, valor do tipo errado) ou `null`. */
export function uiThemeProblem(theme: unknown): string | null {
  if (typeof theme !== 'object' || theme === null) return `expected { font?, color?, styles? }, got ${JSON.stringify(theme)}`;
  const th = theme as UiTheme;
  for (const k of Object.keys(th)) if (!['font', 'color', 'styles'].includes(k)) return `unknown key '${k}' (known: font, color, styles)`;
  if (th.font !== undefined && !PROPS.font(th.font)) return `font: expected an asset id or CSS font family, got ${JSON.stringify(th.font)}`;
  if (th.color !== undefined && typeof th.color !== 'string') return `color: expected a CSS color, got ${JSON.stringify(th.color)}`;
  for (const [name, spec] of Object.entries(th.styles ?? {})) {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return `styles.${name}: style names are kebab-case`;
    const problem = props(spec, `styles.${name}`, true);
    if (problem) return problem;
  }
  return null;
}

function props(spec: unknown, path: string, states: boolean): string | null {
  if (typeof spec !== 'object' || spec === null) return `${path}: expected an object, got ${JSON.stringify(spec)}`;
  for (const [k, v] of Object.entries(spec)) {
    if (states && (UI_STATES as readonly string[]).includes(k)) {
      const problem = props(v, `${path}.${k}`, false);
      if (problem) return problem;
    } else if (!(k in PROPS)) return `${path}: unknown property '${k}' (known: ${Object.keys(PROPS).join(', ')}${states ? `, ${UI_STATES.join(', ')}` : ''})`;
    else if (!PROPS[k as keyof UiStyleProps](v)) return `${path}.${k}: invalid value ${JSON.stringify(v)}`;
  }
  return null;
}

/** Ids de asset que o tema usa: fontes (quando o valor parece um id) e skins. Para o `vibe check` conferir. */
export function uiThemeAssets(theme: UiTheme): Array<{ id: string; kind: 'font' | 'skin'; path: string }> {
  const out: Array<{ id: string; kind: 'font' | 'skin'; path: string }> = [];
  if (theme.font) out.push({ id: theme.font, kind: 'font', path: 'ui.font' });
  for (const [name, spec] of Object.entries(theme.styles ?? {})) {
    for (const [state, p] of [['', spec], ...UI_STATES.map((s) => [`.${s}`, spec[s]] as const)] as const) {
      if (p?.font) out.push({ id: p.font, kind: 'font', path: `ui.styles.${name}${state}.font` });
      if (p?.skin) out.push({ id: p.skin, kind: 'skin', path: `ui.styles.${name}${state}.skin` });
    }
  }
  return out;
}
