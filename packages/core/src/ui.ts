/**
 * UI do jogo como estado (RFC-001 §12, #58). Elementos são entidades com
 * componentes `Ui*` e ids estáveis; filhos são `painel/nome`. Clique, navegação
 * e confirmação entram no começo do tick (como input), viram evento
 * `ui.clicked` e são gravados para replay. O texto exibido fica no estado:
 * testes e agentes conferem a UI sem screenshot. O desenho é do runtime
 * (overlay DOM em `@vibe-engine/web`).
 */
import { defineComponent } from './component.ts';
import { defineEvent, type EventDef } from './event.ts';
import { defineSystem, type SystemDef } from './system.ts';
import { t } from './schema.ts';
import type { World } from './world.ts';

export const UiAnchor = defineComponent('UiAnchor', {
  corner: t.enum(['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'] as const, { default: 'top-left' }),
  margin: t.number({ default: 8, unit: 'px' }),
  offset: t.vec2(),
}, { net: 'local' });

/** Layout dos filhos (`painel/filho`), na ordem de spawn. */
export const UiStack = defineComponent('UiStack', {
  direction: t.enum(['column', 'row'] as const, { default: 'column' }),
  gap: t.number({ default: 8, min: 0, unit: 'px' }),
  padding: t.number({ min: 0, unit: 'px' }),
  align: t.enum(['center', 'start', 'end', 'stretch'] as const, { default: 'center', doc: 'stretch: filhos com a largura do painel' }),
  background: t.string({ doc: "cor CSS do fundo ('' = transparente)" }),
}, { net: 'local' });

export const UiText = defineComponent('UiText', {
  text: t.string(),
  size: t.number({ min: 0, unit: 'px', doc: '0 = do tema' }),
  color: t.optional(t.color(), { doc: 'null = do tema' }),
}, { net: 'local' });

/** Estilos do tema (`vibe.config.ts` → `ui.styles`) que o elemento usa, separados por espaço: `'panel'`, `'button primary'`. */
export const UiStyle = defineComponent('UiStyle', {
  use: t.string({ doc: "nomes em ui.styles, separados por espaço" }),
}, { net: 'local' });

export const UiButton = defineComponent('UiButton', {
  label: t.string(),
  disabled: t.boolean(),
}, { net: 'local' });

export const UiImage = defineComponent('UiImage', {
  asset: t.asset('image'),
  /** Frame da folha (`.meta.json`); ignorado em imagem simples. */
  frame: t.int({ min: 0 }),
  width: t.number({ min: 0, unit: 'px', doc: '0 = tamanho da imagem' }),
  height: t.number({ min: 0, unit: 'px' }),
}, { net: 'local' });

/**
 * Campo de texto. O texto digitado é estado (`value`): o overlay manda o texto
 * inteiro a cada mudança por `world.ui.type`, como testes e agentes. Cada mudança vira
 * `ui.changed`; Enter (ou `confirm` com o campo focado) vira `ui.submitted`. Entra na
 * navegação de foco junto com os botões.
 */
export const UiInput = defineComponent('UiInput', {
  value: t.string(),
  placeholder: t.string(),
  maxLength: t.int({ default: 32, min: 1 }),
  disabled: t.boolean(),
}, { net: 'local' });

/** Painel que prende o foco: enquanto visível, teclado/gamepad navegam só nos botões dele. */
export const UiFocus = defineComponent('UiFocus', {
  trap: t.boolean({ default: true }),
}, { net: 'local' });

/** Tag no botão com foco (posta e tirada pela engine). */
export const UiFocused = defineComponent('UiFocused', {}, { net: 'local' });

export const UiClicked = defineEvent<{ entity: string }>('ui.clicked');
/** O texto de um `UiInput` mudou (já limpo e cortado em `maxLength`). */
export const UiChanged = defineEvent<{ entity: string; value: string }>('ui.changed');
/** Enter num `UiInput`. */
export const UiSubmitted = defineEvent<{ entity: string; value: string }>('ui.submitted');

export type UiDirection = 'next' | 'prev';
export type UiCommand = { frame: number; kind: 'click'; entity: string } | { frame: number; kind: 'navigate'; dir: UiDirection } | { frame: number; kind: 'confirm' }
  | { frame: number; kind: 'type'; entity: string; value: string } | { frame: number; kind: 'submit'; entity: string } | { frame: number; kind: 'focus'; entity: string };

/** Texto de campo: sem caracteres de controle (quebra de linha, tab...) e no máximo `max` unidades UTF-16 (como o `maxLength` do HTML e do `t.string`), sem partir emoji. */
export const cleanText = (value: string, max: number) => value.replace(/\p{Cc}/gu, '').slice(0, max).replace(/[\uD800-\uDBFF]$/, '');

/** Visível de verdade: a entidade e todos os pais (`a/b/c` → `a`, `a/b`). */
export function uiVisible(world: World, id: string): boolean {
  if (!world.exists(id) || !world.entity(id).visible) return false;
  const slash = id.lastIndexOf('/');
  return slash < 0 || uiVisible(world, id.slice(0, slash));
}

/** Botões e campos que aceitam foco agora, em ordem de spawn; dentro do painel com foco preso, se houver. */
export function uiScope(world: World): { trap: string | null; buttons: string[] } {
  const traps = world.query(UiFocus).filter((e) => e.read(UiFocus).trap && uiVisible(world, e.id));
  const trap = traps.at(-1)?.id ?? null; // o último aberto manda
  const buttons = world.query().filter((e) => (e.has(UiButton) ? !e.read(UiButton).disabled : e.has(UiInput) && !e.read(UiInput).disabled)
    && uiVisible(world, e.id) && (!trap || e.id.startsWith(`${trap}/`))).map((e) => e.id);
  return { trap, buttons };
}

/**
 * Aplica os comandos de UI do tick (chamado pelo world antes dos stages).
 * Garante foco no painel preso aberto; `navigate` dá a volta; `confirm` clica no focado.
 */
export function uiStep(world: World, commands: readonly UiCommand[], emit: <T>(event: EventDef<T>, payload: T) => void): void {
  const { trap, buttons } = uiScope(world);
  const before = world.query(UiFocused).map((e) => e.id);
  let focused = before[0] ?? null;
  const focus = (id: string | null) => { focused = id; };
  if (trap && (!focused || !buttons.includes(focused))) focus(buttons[0] ?? null);
  if (!trap && focused && !buttons.includes(focused)) focus(null);
  const isInput = (id: string) => world.entity(id).has(UiInput);
  const submit = (id: string) => emit(UiSubmitted, { entity: id, value: world.entity(id).read(UiInput).value });
  for (const c of commands) {
    if (c.kind === 'click' || c.kind === 'type' || c.kind === 'submit' || c.kind === 'focus') {
      if (!buttons.includes(c.entity)) continue; // escondido, desabilitado ou fora do painel desde que o comando foi pedido
      focus(c.entity);
      if (c.kind === 'click' && !isInput(c.entity)) emit(UiClicked, { entity: c.entity });
      else if (c.kind === 'submit' && isInput(c.entity)) submit(c.entity);
      else if (c.kind === 'type' && isInput(c.entity)) {
        const field = world.entity(c.entity).read(UiInput);
        const value = cleanText(c.value, field.maxLength);
        if (value !== field.value) { world.entity(c.entity).write(UiInput).value = value; emit(UiChanged, { entity: c.entity, value }); }
      }
    } else if (c.kind === 'navigate') {
      if (buttons.length === 0) continue;
      const i = focused ? buttons.indexOf(focused) : -1;
      const next = c.dir === 'next' ? (i + 1) % buttons.length : (i <= 0 ? buttons.length : i) - 1;
      focus(buttons[next]!);
    } else if (focused && buttons.includes(focused)) {
      if (isInput(focused)) submit(focused); else emit(UiClicked, { entity: focused });
    }
  }
  // Uma mudança só no fim (add/remove são comandos aplicados no fim do passo de UI).
  for (const id of before) if (id !== focused && world.exists(id)) world.entity(id).remove(UiFocused);
  if (focused && !before.includes(focused)) world.entity(focused).add(UiFocused());
}

/**
 * System que mantém textos de UI em dia com o estado: `bindText('ui.hud', { 'hud/coins': (w) => ... })`.
 * Roda em `update` e só escreve quando o texto muda.
 */
export function bindText(id: string, bindings: Record<string, (world: World) => string>): SystemDef {
  return defineSystem(id, {
    stage: 'update',
    update({ world }) {
      for (const [entity, text] of Object.entries(bindings)) {
        if (!world.exists(entity) || !world.entity(entity).has(UiText)) continue;
        const value = text(world);
        if (world.entity(entity).read(UiText).text !== value) world.entity(entity).write(UiText).text = value;
      }
    },
  });
}
