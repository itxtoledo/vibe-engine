import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '@vibe-engine/cli';

const here = fileURLToPath(new URL('.', import.meta.url));

async function vibe(...argv: string[]) {
  return vibeIn('fixtures/game', ...argv);
}

async function vibeIn(dir: string, ...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { cwd: join(here, dir), stdout: (s) => out.push(s), stderr: (s) => err.push(s) });
  const text = out.join('\n');
  return { code, text, err: err.join('\n'), json: argv.includes('--json') ? JSON.parse(text) : undefined };
}


test('run --json: frames, event counts, entities, hash; same seed and inputs give the same hash', async () => {
  const a = await vibe('run', '--headless', '--scene', 'counting', '--frames', '20', '--json');
  assert.equal(a.code, 0);
  assert.equal(a.json.schema, 'vibe.cli/1');
  assert.equal(a.json.command, 'run');
  assert.equal(a.json.frames, 20);
  assert.equal(a.json.simTimeMs, 20 * 1000 / 60);
  assert.deepEqual(a.json.events, { 'test.ticked': 4 });
  assert.deepEqual(a.json.entities, { counter: { Counter: { value: 20 } } });
  assert.match(a.json.hash, /^[0-9a-f]{8}$/);
  assert.ok(a.json.metrics.tickMs.p95 >= a.json.metrics.tickMs.p50);
  const b = await vibe('run', '--scene', 'counting', '--frames', '20', '--json');
  assert.equal(b.json.hash, a.json.hash);
});

test('--inputs replays recorded changes; --entities/--components filter the output', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vibe-cli-'));
  const inputs = join(dir, 'inputs.json');
  writeFileSync(inputs, JSON.stringify([{ frame: 2, action: 'bump', value: true }, { frame: 3, action: 'bump', value: false }]));
  const r = await vibe('run', '--scene', 'counting', '--frames', '5', '--inputs', inputs, '--entities', 'counter', '--components', 'Counter', '--json');
  assert.equal(r.code, 0);
  assert.equal(r.json.entities.counter.Counter.value, 14); // 1 + 1 + 10 + 1 + 1

  writeFileSync(inputs, JSON.stringify([{ frame: 0, action: 'fly', value: true }]));
  const bad = await vibe('run', '--scene', 'counting', '--inputs', inputs, '--json');
  assert.equal(bad.code, 1);
  assert.equal(bad.json.error.code, 'inputs-invalid');
  assert.match(bad.json.error.hint, /known actions: bump/);

  writeFileSync(inputs, JSON.stringify([{ frame: -1, action: 'bump', value: true }]));
  assert.equal((await vibe('run', '--scene', 'counting', '--inputs', inputs, '--json')).json.error.detail.index, 0);
});

test('a system that throws gives world-error with the game file as source', async () => {
  const r = await vibe('run', '--scene', 'crashing', '--frames', '10', '--json');
  assert.equal(r.code, 1);
  assert.equal(r.json.error.code, 'world-error');
  assert.match(r.json.error.message, /system 'test\.boom' \(fixedUpdate, tick 3\) failed: kaboom/);
  assert.equal(r.json.error.source, 'src/scenes/crashing.scene.ts:5');
  assert.equal(r.json.error.detail.frame, 3);

  const human = await vibe('run', '--scene', 'crashing');
  assert.match(human.err, /error world-error: .*kaboom\n {2}at src\/scenes\/crashing\.scene\.ts:5/);
});

test('error codes: project, scene, usage, unknown command', async () => {
  const cases: Array<[string, string[], string, number]> = [
    ['fixtures', ['run'], 'config-not-found', 1],
    ['fixtures/duplicate', ['run'], 'duplicate-id', 1],
    ['fixtures/bad-scene', ['run'], 'scene-invalid', 1],
    ['fixtures/game', ['run', '--scene', 'level-9'], 'scene-not-found', 1],
    ['fixtures/game', ['run', '--frames', 'abc'], 'usage', 2],
    ['fixtures/game', ['run', '--frames', '-3'], 'usage', 2],
    ['fixtures/game', ['run', '--fly'], 'usage', 2],
    ['fixtures/game', ['info', '--component', 'Nope'], 'component-not-found', 1],
    ['fixtures/game', ['dance'], 'unknown-command', 2],
    ['fixtures/bad-asset', ['assets'], 'asset-invalid', 1],
    ['fixtures/dup-asset', ['assets'], 'duplicate-id', 1],
    ['fixtures/missing-asset', ['check'], 'check-failed', 1],
    ['fixtures/bad-map', ['map', 'check'], 'module-failed', 1],
    ['fixtures/game', ['map', 'show', 'nope'], 'map-not-found', 1],
    ['fixtures/game', ['map', 'dance'], 'usage', 2],
  ];
  for (const [dir, argv, code, exit] of cases) {
    const r = await vibeIn(dir, ...argv, '--json');
    assert.equal(r.json.error.code, code, `${dir}: ${argv.join(' ')}`);
    assert.equal(r.code, exit, `${dir}: ${argv.join(' ')}`);
    assert.equal(r.json.schema, 'vibe.cli/1');
    assert.equal(typeof r.json.error.message, 'string');
  }
  const dup = await vibeIn('fixtures/duplicate', 'run', '--json');
  assert.deepEqual(dup.json.error.detail, { kind: 'component', id: 'Health', files: ['src/a.component.ts', 'src/b.component.ts'] });
  assert.deepEqual((await vibe('run', '--scene', 'x', '--json')).json.error.detail, { scenes: ['counting', 'crashing'] });
});

test('run without --scene uses startScene from vibe.config.ts', async () => {
  const r = await vibe('run', '--frames', '1', '--json');
  assert.equal(r.json.scene, 'counting');
});

test('info lists what discovery found: scene id = file name, components with schema, events, input', async () => {
  const r = await vibe('info', '--json');
  assert.equal(r.code, 0);
  assert.equal(r.json.dimension, '2d');
  assert.equal(r.json.startScene, 'counting');
  assert.deepEqual(r.json.input, { file: 'src/controls.input.ts', actions: { bump: 'button' } });
  assert.deepEqual(r.json.scenes, [
    { id: 'counting', file: 'src/scenes/counting.scene.ts', systems: ['test.count'], listeners: [], next: 'crashing' },
    { id: 'crashing', file: 'src/scenes/crashing.scene.ts', systems: ['test.boom'], listeners: [], next: null },
  ]);
  assert.deepEqual(r.json.components, [{ id: 'Counter', file: 'src/counter.component.ts', fields: { value: { kind: 'int', default: 0, doc: 'ticks counted' } } }]);
  assert.deepEqual(r.json.events, [{ id: 'test.ticked', file: 'src/game.events.ts' }]);
  assert.deepEqual((await vibe('info', '--component', 'Counter', '--json')).json.components.length, 1);
});

test('help --tree --json describes every command from the registry, with its closed error codes', async () => {
  const tree = await vibe('help', '--tree', '--json');
  assert.equal(tree.code, 0);
  assert.deepEqual(tree.json.commands.map((c: { name: string }) => c.name), ['create', 'run', 'replay', 'runs', 'screenshot', 'test', 'dev', 'serve', 'net bench', 'build', 'info', 'assets', 'check', 'map', 'session start', 'session list', 'session status', 'session step', 'session pause', 'session resume', 'session reset', 'session input', 'session query', 'session inspect', 'session events', 'session state', 'session save', 'session stop', 'help']);
  const run = tree.json.commands.find((c: { name: string }) => c.name === 'run');
  assert.equal(run.flags.frames.type, 'number');
  assert.equal(run.flags.json.type, 'boolean');
  assert.ok('world-error' in run.errors && 'usage' in run.errors);
  assert.ok('hash' in run.output);
  assert.deepEqual((await vibe('help', 'run', '--json')).json.commands, [run]);
  assert.deepEqual((await vibe('run', '--help', '--json')).json.commands, [run]);
  assert.match((await vibe()).text, /run +Run a scene/);
});

test('assets lists the catalog: id, kind, size, hash, image size; check passes on a valid project', async () => {
  const r = await vibe('assets', '--json');
  assert.equal(r.code, 0);
  assert.deepEqual(r.json.assets.map((a: { id: string; kind: string }) => [a.id, a.kind]), [['models/box', 'model'], ['sprites/dot', 'image']]);
  const dot = r.json.assets[1];
  assert.equal(dot.file, 'assets/sprites/dot.png');
  assert.equal(dot.width, 4);
  assert.equal(dot.height, 3);
  assert.match(dot.hash, /^[0-9a-f]{12}$/);
  assert.equal(dot.frames, 2, '4x3 image with 2x3 frames');
  assert.deepEqual(dot.animations, ['blink']);
  assert.deepEqual((await vibe('assets', '--kind', 'model', '--json')).json.assets.map((a: { id: string }) => a.id), ['models/box']);
  const ok = await vibe('check', '--json');
  assert.equal(ok.code, 0, ok.text);
  assert.deepEqual([ok.json.ok, ok.json.scenes, ok.json.assets], [true, 2, 2]);
});

test('asset diagnostics point at the file: bad format, duplicate id, missing reference (with line)', async () => {
  const bad = await vibeIn('fixtures/bad-asset', 'assets', '--json');
  assert.equal(bad.json.error.source, 'assets/sprites/broken.png');
  assert.match(bad.json.error.message, /not a PNG/);
  const dup = await vibeIn('fixtures/dup-asset', 'assets', '--json');
  assert.deepEqual(dup.json.error.detail.files, ['assets/a.jpg', 'assets/a.png']);
  const meta = await vibeIn('fixtures/bad-meta', 'assets', '--json');
  assert.equal(meta.json.error.code, 'asset-invalid');
  assert.equal(meta.json.error.source, 'assets/sprites/hero.meta.json');
  assert.match(meta.json.error.message, /animations.run: frame 2 is outside the sheet \(0..1\)/);
  const missing = await vibeIn('fixtures/missing-asset', 'check', '--json');
  const [problem] = missing.json.error.detail.problems;
  assert.equal(problem.scene, 'level');
  assert.equal(problem.source, 'src/level.scene.ts:5');
  assert.match(problem.message, /Icon.image: unknown asset 'sprites\/sign'/);
});

test('map show prints the map with a ruler; map check lists maps; a broken map points at its rule and file', async () => {
  const shown = await vibe('map', 'show', 'test-map', '--json');
  assert.equal(shown.code, 0);
  assert.equal(shown.json.file, 'src/test.map.ts');
  assert.deepEqual([shown.json.width, shown.json.height], [3, 2]);
  assert.match(shown.json.text, /^0 P\.\.$/m);
  assert.deepEqual((await vibe('map', 'check', '--json')).json.maps.map((m: { id: string }) => m.id), ['test-map']);
  const bad = await vibeIn('fixtures/bad-map', 'map', 'check', '--json');
  assert.match(bad.json.error.message, /row 0 col 2: 'e' \(enemy\) needs 'ground' below it/);
  assert.equal(bad.json.error.source, 'src/arena.map.ts:3');
});

test('vibe check validates the UI theme: skins need a 9-slice meta, font ids must exist', async () => {
  const r = await vibeIn('fixtures/ui-theme', 'check', '--json');
  assert.equal(r.json.error.code, 'check-failed');
  const messages = r.json.error.detail.problems.map((p: { message: string }) => p.message);
  assert.equal(messages.length, 2, messages.join('\n'));
  assert.match(messages[0], /ui.styles.panel.skin: 'ui\/panel' must be an image .* "slice"/);
  assert.match(messages[1], /ui.styles.title.font: 'fonts\/missing' is not a font/);
  const assets = await vibeIn('fixtures/ui-theme', 'assets', '--json');
  assert.deepEqual(assets.json.assets.find((a: { id: string }) => a.id === 'ui/button').slice, 1);
  assert.equal(assets.json.assets.find((a: { id: string }) => a.id === 'fonts/pixel').kind, 'font');
});

test('shaders: *.shader.ts is discovered; vibe check reports an unknown shader id with a suggestion and the scene', async () => {
  const { loadProject } = await import('@vibe-engine/cli');
  const project = await loadProject(join(here, 'fixtures/shaders'));
  assert.deepEqual(project.shaders.map((s) => [s.id, s.file, Object.keys(s.def.uniforms)]), [['ripple', 'src/fx/ripple.shader.ts', ['amount', 'tint']]]);
  const r = await vibeIn('fixtures/shaders', 'check', '--json');
  assert.equal(r.json.error.code, 'check-failed');
  const problems = r.json.error.detail.problems;
  assert.equal(problems.length, 1, JSON.stringify(problems));
  assert.equal(problems[0].code, 'shader-missing');
  assert.equal(problems[0].scene, 'stage');
  assert.match(problems[0].message, /typo.SpriteShader.shader: unknown shader 'glow'/);
  assert.match(problems[0].message, /ripple/); // o shader do projeto aparece na lista de opções
});

test('vibe test runs gameTest files headless; a changed mechanic fails with tick, inputs and events', () => {
  // Subprocesso: o node:test não roda run() aninhado dentro de um arquivo de teste.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const vibeTest = (cwd: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, [join(here, '../src/bin.ts'), 'test', ...args, '--json'], { cwd, env, encoding: 'utf8' });
    return { code: r.status, json: JSON.parse(r.stdout) };
  };
  const ok = vibeTest(join(here, 'fixtures/game'));
  assert.equal(ok.code, 0);
  assert.deepEqual(ok.json.files, ['tests/counter.test.ts']);
  assert.equal(ok.json.passed, 1);
  assert.equal(ok.json.tests[0].file, 'tests/counter.test.ts');
  assert.equal(vibeTest(join(here, 'fixtures/game'), 'nothing-matches').json.error.code, 'no-tests');

  // Cópia do fixture dentro do repo (resolve @vibe-engine/*) com o bump valendo 20 em vez de 10.
  const dir = mkdtempSync(join(here, '.tmp-game-'));
  try {
    cpSync(join(here, 'fixtures/game'), dir, { recursive: true });
    const sys = join(dir, 'src/count.system.ts');
    writeFileSync(sys, readFileSync(sys, 'utf8').replace('? 10 : 1', '? 20 : 1'));
    const { code, json: { error } } = vibeTest(dir);
    assert.equal(code, 1);
    assert.equal(error.code, 'tests-failed');
    assert.equal(error.detail.failed, 1);
    const msg = error.detail.tests[0].error;
    assert.match(msg, /24 !== 14/);
    assert.match(msg, /at tick 5 \(scene counting, seed 1\)/);
    assert.match(msg, /last inputs: bump=true@4/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
