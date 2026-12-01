import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World, UiAnchor, UiButton, UiChanged, UiFocus, UiFocused, UiInput, UiStack, UiSubmitted, UiText, UiClicked, bindText, defineComponent, defineInput, defineSystem, definePrefab, t } from '@vibe-engine/core';

const Score = defineComponent('Score', { coins: t.int() });
const menu = definePrefab('menu', () => ({
  components: [UiAnchor({ corner: 'center' }), UiStack(), UiFocus()],
  children: { play: [UiButton({ label: 'jogar' })], options: [UiButton({ label: 'opções' })], quit: [UiButton({ label: 'sair', disabled: true })] },
}));

function arena() {
  const w = new World();
  const clicks: string[] = [];
  w.addSystems([defineSystem('test.clicks', { stage: 'update', reads: [UiClicked], update: ({ events }) => { for (const c of events.read(UiClicked)) clicks.push(c.entity); } })]);
  w.spawn('hud', [UiAnchor(), UiText({ text: '' })]);
  w.spawn('score', [Score()]);
  w.spawn('main', menu());
  return { w, clicks };
}

test('a visible focus-trap panel gets focus on its first enabled button; navigate wraps; confirm clicks', () => {
  const { w, clicks } = arena();
  w.step(1);
  assert.equal(w.ui.focused(), 'main/play');
  assert.deepEqual(w.ui.buttons(), ['main/play', 'main/options'], 'disabled buttons are skipped');
  w.ui.navigate('next');
  w.step(1);
  assert.equal(w.ui.focused(), 'main/options');
  w.ui.navigate('next');
  w.step(1);
  assert.equal(w.ui.focused(), 'main/play', 'wraps around');
  w.ui.navigate('prev');
  w.ui.confirm();
  w.step(1);
  assert.deepEqual(clicks, ['main/options']);
  assert.ok(w.entity('main/options').has(UiFocused), 'focus is state (UiFocused tag)');
});

test('click by id emits ui.clicked the same tick; hidden or disabled buttons ignore clicks; unknown ids throw', () => {
  const { w, clicks } = arena();
  w.ui.click('main/play');
  w.step(1);
  assert.deepEqual(clicks, ['main/play']);
  w.ui.click('main/quit'); // desabilitado
  w.entity('main').hide();
  w.ui.click('main/options'); // painel escondido
  w.step(1);
  assert.deepEqual(clicks, ['main/play']);
  assert.equal(w.ui.focused(), null, 'no focus without a visible panel');
  assert.throws(() => w.ui.click('main/nope'), /not a button \(buttons now: none\)/);
});

test('bindText keeps UI text in sync with state (checked headless, no render)', () => {
  const w = new World();
  w.spawn('score', [Score({ coins: 2 })]);
  w.spawn('hud', [UiAnchor(), UiText()]);
  w.addSystems([
    defineSystem('test.collect', { update: ({ world, time }) => { if (time.tick === 1) world.entity('score').write(Score).coins++; } }),
    bindText('ui.hud', { hud: (world) => `moedas ${world.entity('score').read(Score).coins}` }),
  ]);
  w.step(1);
  assert.equal(w.entity('hud').read(UiText).text, 'moedas 2');
  w.step(1);
  assert.equal(w.entity('hud').read(UiText).text, 'moedas 3');
});

test('UI commands are recorded and replay to the same state and events', () => {
  const live = arena();
  live.w.step(2);
  live.w.ui.navigate('next');
  live.w.step(3);
  live.w.ui.confirm();
  live.w.step(2);
  const replay = arena();
  replay.w.ui.schedule(live.w.ui.recorded());
  replay.w.step(7);
  assert.deepEqual(replay.clicks, live.clicks);
  assert.equal(replay.w.hash(), live.w.hash());
});

function form() {
  const w = new World({ input: defineInput({ jump: { type: 'button', keyboard: ['KeyW'] } }) });
  const seen: Array<[string, string, string]> = [];
  w.addSystems([defineSystem('test.form', {
    stage: 'update', reads: [UiChanged, UiSubmitted, UiClicked],
    update: ({ events, input }) => {
      for (const e of events.read(UiChanged)) seen.push(['changed', e.entity, e.value]);
      for (const e of events.read(UiSubmitted)) seen.push(['submitted', e.entity, e.value]);
      for (const e of events.read(UiClicked)) seen.push(['clicked', e.entity, '']);
      if (input.pressed('jump')) seen.push(['jump', '', '']);
    },
  })]);
  w.spawn('lobby', definePrefab('form', () => ({
    components: [UiAnchor({ corner: 'center' }), UiStack(), UiFocus()],
    children: { name: [UiInput({ placeholder: 'seu nome', maxLength: 6 })], go: [UiButton({ label: 'entrar' })] },
  }))());
  return { w, seen };
}

test('UiInput: typed text is state (cleaned, cut at maxLength) and each change is a ui.changed event; game actions do not fire', () => {
  const { w, seen } = form();
  w.step(1);
  assert.equal(w.ui.focused(), 'lobby/name', 'inputs take focus like buttons (first in the trap panel)');
  assert.deepEqual(w.ui.buttons(), ['lobby/name', 'lobby/go']);
  w.ui.type('lobby/name', 'Ser');
  w.ui.type('lobby/name', 'Sergio\nBanhos'); // o texto inteiro a cada mudança, como o overlay manda
  w.step(1);
  assert.equal(w.entity('lobby/name').read(UiInput).value, 'Sergio');
  assert.deepEqual(seen, [['changed', 'lobby/name', 'Ser'], ['changed', 'lobby/name', 'Sergio']]);
  w.ui.type('lobby/name', 'Sergio'); // igual: sem evento
  w.step(1);
  assert.equal(seen.length, 2);
  assert.ok(!seen.some(([k]) => k === 'jump'), 'typing a W never became the jump action');
  assert.throws(() => w.ui.type('lobby/go', 'x'), /not an input \(inputs now: lobby\/name\)/);
});

test('UiInput: submit (Enter) and confirm on a focused input emit ui.submitted; navigation moves on to the buttons; hidden inputs ignore typing; replays', () => {
  const live = form();
  live.w.ui.type('lobby/name', 'Ana');
  live.w.ui.submit('lobby/name');
  live.w.step(1);
  live.w.ui.confirm(); // foco no campo: confirmar = enviar
  live.w.ui.navigate('next');
  live.w.ui.confirm();
  live.w.step(1);
  assert.deepEqual(live.seen, [['changed', 'lobby/name', 'Ana'], ['submitted', 'lobby/name', 'Ana'], ['submitted', 'lobby/name', 'Ana'], ['clicked', 'lobby/go', '']]);
  live.w.ui.focus('lobby/name');
  live.w.step(1);
  assert.equal(live.w.ui.focused(), 'lobby/name');
  const replay = form();
  replay.w.ui.schedule(live.w.ui.recorded());
  replay.w.step(3);
  assert.deepEqual(replay.seen, live.seen);
  assert.equal(replay.w.hash(), live.w.hash());
  live.w.entity('lobby').hide();
  live.w.ui.type('lobby/name', 'Bia');
  live.w.step(1);
  assert.equal(live.w.entity('lobby/name').read(UiInput).value, 'Ana', 'hidden: ignored');
});
