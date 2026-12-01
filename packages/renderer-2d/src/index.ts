/**
 * Renderer 2D com PixiJS (ADR-0006). Só lê o world: desenha Sprite, Tilemap e
 * posiciona a câmera. Nunca escreve estado, então não afeta determinismo.
 * Browser only: o headless nunca importa este pacote.
 */
import { Application, Assets, Container, Filter, GlProgram, Graphics, Rectangle, Sprite as PixiSprite, Texture, UniformGroup } from 'pixi.js';
import { PostEffect, SHADER_PRESETS, compileGlsl, createEventFeed, createRandom, fnv1a, shaderUseProblem, sheetFrameCount, sheetFrameRect, uniformValues, type ShaderDef, type ShaderOrigin, type SpriteSheetMeta, type World } from '@vibe-engine/core';
import { Camera2D, Label2D, ParticleEmitter2D, RigidBody2D, Sprite, SpriteShader, Tilemap, Transform2D, particleConfig, spawnParticles, stepParticles, type Particle, type ParticleConfig } from '@vibe-engine/2d';
import { cameraStart, cameraStep, type CamState } from './camera.ts';
import { FILTER_VERTEX, filterPrelude } from './shader.ts';
import { createLabelLayer } from './labels.ts';

/** Lado do chunk do tilemap no render, em tiles. */
const TILE_CHUNK = 32;

export interface Renderer2DOptions {
  /** Onde o canvas entra. */
  parent: HTMLElement;
  width: number;
  height: number;
  background?: string;
  /** id → URL (`assetUrls(import.meta.glob(...))`). */
  assets?: Record<string, string>;
  /** id → `.meta.json` das folhas de sprites (`assetMetas(import.meta.glob(...))`). */
  meta?: Record<string, SpriteSheetMeta>;
  /** Pixel art: filtro nearest e posições inteiras na tela (sem linhas entre tiles). */
  pixelPerfect?: boolean;
  /** Shaders do projeto (`*.shader.ts`) e de onde vieram (erro de compilação com arquivo e linha). Os presets já vêm. */
  shaders?: { defs: ShaderDef[]; origins: Record<string, ShaderOrigin> };
}

export interface Renderer2D {
  /** `alpha` (0..1): fração do tick seguinte já decorrida; interpola posições entre ticks. */
  render(world: World, alpha?: number): void;
  /** Chamar antes de cada `world.step(1)`: guarda as posições do tick anterior (a interpolação parte delas). */
  beforeTick(world: World): void;
  /** Coordenadas da janela → mundo, pela câmera do último frame. */
  screenToWorld(clientX: number, clientY: number): { x: number; y: number };
  /** Ouvinte do áudio posicional: centro da vista do último frame (sem tremor) e meia largura visível. */
  listener(): { kind: '2d'; x: number; y: number; halfWidth: number };
  readonly canvas: HTMLCanvasElement;
  destroy(): void;
}

export async function createRenderer2D(opts: Renderer2DOptions): Promise<Renderer2D> {
  const app = new Application();
  await app.init({ preference: 'webgl', width: opts.width, height: opts.height, background: opts.background ?? '#f4f4f2', antialias: !opts.pixelPerfect, roundPixels: !!opts.pixelPerfect });
  opts.parent.appendChild(app.canvas);
  const textures = new Map<string, Texture>();
  await Promise.all(Object.entries(opts.assets ?? {}).map(async ([id, url]) => {
    const texture = await Assets.load<Texture>(url);
    if (opts.pixelPerfect) texture.source.scaleMode = 'nearest';
    textures.set(id, texture);
  }));

  // Frames de folhas de sprites, recortados uma vez.
  const frames = new Map<string, Texture>();
  const frameTexture = (asset: string, index: number, who: string): Texture => {
    const base = textures.get(asset);
    if (!base) throw new Error(`renderer-2d: ${who} uses asset '${asset}', which was not given in assets`);
    const meta = opts.meta?.[asset];
    if (!meta?.frame) return base;
    const key = `${asset}#${index}`;
    let tex = frames.get(key);
    if (!tex) {
      const count = sheetFrameCount(meta, base.width, base.height);
      if (index >= count) throw new Error(`renderer-2d: ${who} asks frame ${index} of '${asset}', which has ${count} frames`);
      const r = sheetFrameRect(meta, base.width, index)!;
      tex = new Texture({ source: base.source, frame: new Rectangle(r.x, r.y, r.width, r.height) });
      frames.set(key, tex);
    }
    return tex;
  };

  // Shaders (#125): GLSL ES 3.0 (ADR-0010). Compila antes no WebGL2 só para ler o log com arquivo e linha.
  const shaders: Record<string, ShaderDef> = { ...SHADER_PRESETS, ...Object.fromEntries((opts.shaders?.defs ?? []).map((d) => [d.id, d])) };
  const gl = (app.renderer as { gl?: WebGL2RenderingContext }).gl;
  const programs = new Map<string, GlProgram>();
  const program = (def: ShaderDef) => {
    let p = programs.get(def.id);
    if (!p) {
      const prelude = filterPrelude(def);
      if (gl) compileGlsl(gl, 'fragment', prelude, def.fragment, def, opts.shaders?.origins[def.id]);
      p = GlProgram.from({ vertex: FILTER_VERTEX, fragment: `${prelude}\n${def.fragment}`, name: `vibe-${def.id}` });
      programs.set(def.id, p);
    }
    return p;
  };
  for (const d of opts.shaders?.defs ?? []) if (d.kind === 'filter') program(d); // erro de compilação aparece ao abrir o jogo
  const PIXI_TYPES: Record<string, string> = { number: 'f32', int: 'i32', color: 'vec4<f32>', vec2: 'vec2<f32>', vec3: 'vec3<f32>' };
  type Fx = { shader: string; filter: Filter; group: UniformGroup; uniforms: Record<string, unknown> };
  const makeFx = (use: { shader: string; uniforms: Record<string, unknown> }, who: string): Fx => {
    const problem = shaderUseProblem(shaders, use, 'filter', who);
    if (problem) throw new Error(`renderer-2d: ${problem.message}`);
    const def = shaders[use.shader]!;
    const spec: Record<string, { value: unknown; type: string }> = { time: { value: 0, type: 'f32' }, uCamera: { value: new Float32Array([0, 0, 1, 0]), type: 'vec4<f32>' }, uScreen: { value: new Float32Array([opts.width, opts.height]), type: 'vec2<f32>' } };
    for (const [n, v] of Object.entries(uniformValues(def))) spec[n] = { value: Array.isArray(v) ? new Float32Array(v) : v, type: PIXI_TYPES[def.uniforms[n]!.kind]! };
    const group = new UniformGroup(spec as never);
    return { shader: use.shader, filter: new Filter({ glProgram: program(def), resources: { vibe: group }, padding: def.padding }), group, uniforms: use.uniforms };
  };
  const spriteFx = new Map<string, Fx & { view: Graphics | PixiSprite }>();
  let postFx: Fx[] = [];
  let postKey = '';
  /** Uniforms do frame: os do componente, `time` (segundos de simulação) e a câmera. */
  const updateFx = (world: World) => {
    const time = world.frame * world.dt;
    for (const fx of [...spriteFx.values(), ...postFx]) {
      const u = fx.group.uniforms as Record<string, any>;
      u.time = time;
      (u.uCamera as Float32Array).set([scene.position.x, scene.position.y, scene.scale.x, 0]);
      for (const [n, v] of Object.entries(uniformValues(shaders[fx.shader]!, fx.uniforms))) {
        if (Array.isArray(v)) (u[n] as Float32Array).set(v);
        else u[n] = v;
      }
    }
  };

  const scene = new Container();
  scene.sortableChildren = true;
  app.stage.addChild(scene);
  const views = new Map<string, { view: Graphics | PixiSprite; key: string }>();
  /** Por tilemap: um container por camada, com um filho por chunk de TILE_CHUNK×TILE_CHUNK tiles; mudar tiles redesenha só os chunks tocados. */
  const maps = new Map<string, { view: Container; key: string; version: number; tiles: number[][]; chunks: Container[][] }>();
  /** Animação atual de cada entidade e o tick em que começou (visual; o estado só guarda o nome). */
  const anims = new Map<string, { name: string; start: number }>();
  let camPrev: CamState | null = null;
  let camCurr: CamState | null = null;
  let listen = { kind: '2d' as const, x: opts.width / 2, y: opts.height / 2, halfWidth: opts.width / 2 };
  let camFrame = 0;
  /** Posições no tick anterior e no atual, para interpolar (render a mais de 60 Hz fica liso). */
  let prevPos = new Map<string, { x: number; y: number; r: number }>();
  // Correção da rede: o cliente de rede a diminui a cada tick; aqui só interpola entre ticks.
  let prevOff = new Map<string, { x: number; y: number; z: number }>();
  const offsetAt = (world: World, id: string, alpha: number) => {
    const b = world.visualOffsets.get(id);
    const a = prevOff.get(id);
    if (!a && !b) return null;
    const lerp = (k: 'x' | 'y') => (a?.[k] ?? 0) + ((b?.[k] ?? 0) - (a?.[k] ?? 0)) * alpha;
    return { x: lerp('x'), y: lerp('y') };
  };
  const positions = (world: World) => {
    const out = new Map<string, { x: number; y: number; r: number }>();
    for (const e of world.query(Transform2D)) { const t = e.read(Transform2D); out.set(e.id, { x: t.x, y: t.y, r: t.rotation }); }
    return out;
  };
  let lastMs = performance.now();
  const feed = createEventFeed(); // eventos novos, inclusive os que a rede trouxe para frames passados
  const shakes: Array<{ amount: number; until: number; seconds: number }> = [];
  // Partículas: visuais, simuladas aqui com seed (a mesma rajada sai sempre igual).
  const groups: Array<{ cfg: ParticleConfig; list: Particle[]; layer: number }> = [];
  const emitters = new Map<string, { carry: number }>();
  const particleView = new Graphics();
  particleView.zIndex = 5;
  scene.addChild(particleView);
  const mix = (a: string, b: string, t: number) => {
    const ca = parseInt(a.slice(1), 16);
    const cb = parseInt(b.slice(1), 16);
    const ch = (s: number) => Math.round(((ca >> s) & 255) + ((((cb >> s) & 255) - ((ca >> s) & 255)) * t));
    return (ch(16) << 16) | (ch(8) << 8) | ch(0);
  };
  let clock = 0; // segundos de render, para o shake
  const labels = createLabelLayer(opts.parent, app.canvas, opts.width);
  /** Rótulos (Label2D): depois da câmera, no mesmo ponto interpolado do sprite; somem com ele. */
  const drawLabels = (world: World, at: (id: string, tr: typeof Transform2D.Type) => { x: number; y: number }) => {
    labels.begin();
    for (const e of world.query(Transform2D, Label2D)) {
      const l = e.read(Label2D);
      const alpha = e.has(Sprite) ? e.read(Sprite).alpha : 1;
      if (!e.visible || world.visualHidden.has(e.id) || !l.text || alpha <= 0) continue;
      const p = at(e.id, e.read(Transform2D));
      labels.draw(e.id, l, scene.position.x + (p.x + l.offset.x) * scene.scale.x, scene.position.y + (p.y + l.offset.y) * scene.scale.y, l.owner !== '' && l.owner === world.localPlayer, alpha);
    }
    labels.end();
  };

  const spriteFrame = (world: World, id: string, s: typeof Sprite.Type): number => {
    if (!s.animation) { anims.delete(id); return s.frame; }
    const meta = opts.meta?.[s.asset];
    const clip = meta?.animations?.[s.animation];
    if (!clip) throw new Error(`renderer-2d: sprite '${id}' plays animation '${s.animation}', which '${s.asset}' does not have (has: ${Object.keys(meta?.animations ?? {}).join(', ') || 'none; add animations to its .meta.json'})`);
    let a = anims.get(id);
    if (!a || a.name !== s.animation) anims.set(id, (a = { name: s.animation, start: world.frame }));
    const step = Math.floor(((world.frame - a.start) * world.dt) * (clip.fps ?? 10));
    const i = clip.loop === false ? Math.min(step, clip.frames.length - 1) : step % clip.frames.length;
    return clip.frames[i]!;
  };

  return {
    canvas: app.canvas,
    screenToWorld(clientX, clientY) {
      const rect = app.canvas.getBoundingClientRect();
      const sx = ((clientX - rect.left) * opts.width) / rect.width;
      const sy = ((clientY - rect.top) * opts.height) / rect.height;
      return { x: (sx - scene.position.x) / scene.scale.x, y: (sy - scene.position.y) / scene.scale.y };
    },
    listener: () => listen,
    beforeTick(world) {
      prevPos = positions(world);
      prevOff = new Map([...world.visualOffsets].map(([id, o]) => [id, { ...o }]));
    },
    render(world, alpha = 1) {
      const now = performance.now();
      const dtFrame = Math.min(0.1, (now - lastMs) / 1000);
      lastMs = now;
      clock += dtFrame;
      const at = (id: string, tr: typeof Transform2D.Type) => {
        const a = prevPos.get(id);
        const b = { x: tr.x, y: tr.y, r: tr.rotation };
        // Sem posição anterior ou com salto grande (teletransporte, respawn): sem interpolar.
        const off = offsetAt(world, id, alpha); // correção da rede deslizando até zero
        const p = !a || Math.abs(b.x - a.x) + Math.abs(b.y - a.y) > 48 ? b : { x: a.x + (b.x - a.x) * alpha, y: a.y + (b.y - a.y) * alpha, r: a.r + (b.r - a.r) * alpha };
        return off ? { x: p.x + off.x, y: p.y + off.y, r: p.r } : p;
      };
      // Eventos de shake emitidos desde o último frame.
      let burstIndex = 0;
      for (const ev of feed(world)) {
        if (ev.name === 'camera.shake') {
          const p = ev.payload as { amount: number; seconds: number };
          shakes.push({ amount: p.amount, seconds: p.seconds, until: clock + p.seconds });
        } else if (ev.name === 'particles.burst') {
          const p = ev.payload as { x: number; y: number; preset: string; config?: Partial<ParticleConfig>; angle?: number };
          const cfg = particleConfig(p.preset, p.config);
          const rnd = createRandom(ev.frame * 7919 + burstIndex++);
          groups.push({ cfg, list: spawnParticles(cfg, p.x, p.y, () => rnd.float(), p.angle ?? 0), layer: 5 });
        }
      }
      // Emissores contínuos: acumulam fração de partícula por frame.
      const liveEmitters = new Set<string>();
      for (const e of world.query(ParticleEmitter2D, Transform2D)) {
        const em = e.read(ParticleEmitter2D);
        liveEmitters.add(e.id);
        const state = emitters.get(e.id) ?? { carry: 0 };
        emitters.set(e.id, state);
        if (!em.active || !uiVisibleEntity(world, e.id)) continue;
        state.carry += em.rate * dtFrame;
        const n = Math.floor(state.carry);
        if (n === 0) continue;
        state.carry -= n;
        const cfg = particleConfig(em.preset);
        const tr = at(e.id, e.read(Transform2D));
        const rnd = createRandom(fnv1a(e.id) ^ world.frame);
        groups.push({ cfg, list: spawnParticles(cfg, tr.x + em.offset.x, tr.y + em.offset.y, () => rnd.float(), 0, n), layer: em.layer });
      }
      for (const id of emitters.keys()) if (!liveEmitters.has(id)) emitters.delete(id);
      particleView.clear();
      for (let i = groups.length - 1; i >= 0; i--) {
        const g = groups[i]!;
        g.list = stepParticles(g.list, g.cfg, dtFrame);
        if (g.list.length === 0) { groups.splice(i, 1); continue; }
        for (const p of g.list) {
          const t = p.age / p.life;
          const size = g.cfg.size[0] + (g.cfg.size[1] - g.cfg.size[0]) * t;
          particleView.rect(p.x - size / 2, p.y - size / 2, size, size).fill({ color: mix(g.cfg.color[0], g.cfg.color[1], t), alpha: g.cfg.alpha[0] + (g.cfg.alpha[1] - g.cfg.alpha[0]) * t });
        }
      }

      const seen = new Set<string>();
      for (const e of world.query(Transform2D, Sprite)) {
        seen.add(e.id);
        const s = e.read(Sprite);
        const tr = e.read(Transform2D);
        const texture = s.asset ? frameTexture(s.asset, spriteFrame(world, e.id, s), `sprite '${e.id}'`) : undefined;
        const key = texture ? 't' : `g:${s.color}:${s.width}:${s.height}:${s.anchor.x}:${s.anchor.y}`;
        let entry = views.get(e.id);
        // Trocar frame ou asset só troca a textura, sem recriar a view.
        if (entry && key === 't' && entry.view instanceof PixiSprite && entry.view.texture !== texture) entry.view.texture = texture!;
        if (!entry || entry.key !== key) {
          entry?.view.destroy();
          const view = texture ? new PixiSprite(texture) : new Graphics().rect(-s.anchor.x * s.width, -s.anchor.y * s.height, s.width, s.height).fill(s.color);
          scene.addChild(view);
          entry = { view, key };
          views.set(e.id, entry);
        }
        const v = entry.view;
        if (v instanceof PixiSprite) v.anchor.set(s.anchor.x, s.anchor.y);
        const p = at(e.id, tr);
        v.position.set(p.x, p.y);
        v.rotation = p.r;
        v.scale.set(tr.scaleX * (s.flipX ? -1 : 1), tr.scaleY);
        v.alpha = s.alpha;
        v.zIndex = s.layer;
        v.visible = e.visible && !world.visualHidden.has(e.id);
        const ss = e.has(SpriteShader) ? e.read(SpriteShader) : null;
        let fx = spriteFx.get(e.id);
        if (fx && (!ss || fx.shader !== ss.shader || fx.view !== v)) { if (fx.view === v) v.filters = null; fx.filter.destroy(); spriteFx.delete(e.id); fx = undefined; }
        if (ss && !fx) {
          fx = { ...makeFx(ss, `${e.id}.SpriteShader`), view: v };
          v.filters = [fx.filter];
          spriteFx.set(e.id, fx);
        }
        if (fx && ss) fx.uniforms = ss.uniforms;
      }
      for (const [id, entry] of views) {
        if (seen.has(id)) continue;
        entry.view.destroy();
        views.delete(id);
        anims.delete(id);
        spriteFx.get(id)?.filter.destroy();
        spriteFx.delete(id);
      }

      // Tilemaps: recriados quando tamanho, tileset ou camadas mudam; com só `version` mudando, redesenha os chunks com tiles diferentes.
      const seenMaps = new Set<string>();
      for (const e of world.query(Transform2D, Tilemap)) {
        seenMaps.add(e.id);
        const tm = e.read(Tilemap);
        const tr = e.read(Transform2D);
        const key = JSON.stringify([tm.tileset, tm.width, tm.height, tm.tileWidth, tm.tileHeight, tm.layers.map((l) => [l.name, l.z])]);
        const cols = Math.ceil(tm.width / TILE_CHUNK);
        const drawChunk = (box: Container, tiles: number[], ci: number) => {
          const x0 = (ci % cols) * TILE_CHUNK, y0 = Math.floor(ci / cols) * TILE_CHUNK;
          for (let y = y0; y < Math.min(tm.height, y0 + TILE_CHUNK); y++) {
            for (let x = x0; x < Math.min(tm.width, x0 + TILE_CHUNK); x++) {
              const frame = tiles[y * tm.width + x] ?? -1;
              if (frame < 0) continue;
              const tile = new PixiSprite(frameTexture(tm.tileset, frame, `tilemap '${e.id}'`));
              tile.position.set(x * tm.tileWidth, y * tm.tileHeight);
              box.addChild(tile);
            }
          }
        };
        let entry = maps.get(e.id);
        if (!entry || entry.key !== key) {
          entry?.view.destroy({ children: true });
          const view = new Container();
          view.sortableChildren = true;
          const chunks = tm.layers.map((layer) => {
            const box = new Container();
            box.zIndex = layer.z;
            view.addChild(box);
            return Array.from({ length: cols * Math.ceil(tm.height / TILE_CHUNK) }, (_, ci) => {
              const chunk = new Container();
              drawChunk(chunk, layer.tiles, ci);
              box.addChild(chunk);
              return chunk;
            });
          });
          scene.addChild(view);
          entry = { view, key, version: tm.version, tiles: tm.layers.map((l) => l.tiles.slice()), chunks };
          maps.set(e.id, entry);
        } else if (entry.version !== tm.version) {
          entry.version = tm.version;
          tm.layers.forEach((layer, li) => {
            const old = entry!.tiles[li]!;
            const dirty = new Set<number>();
            for (let i = 0; i < layer.tiles.length; i++) if (layer.tiles[i] !== old[i]) dirty.add(Math.floor(Math.floor(i / tm.width) / TILE_CHUNK) * cols + Math.floor((i % tm.width) / TILE_CHUNK));
            for (const ci of dirty) {
              const chunk = entry!.chunks[li]![ci]!;
              for (const child of chunk.removeChildren()) child.destroy();
              drawChunk(chunk, layer.tiles, ci);
            }
            entry!.tiles[li] = layer.tiles.slice();
          });
        }
        entry.view.position.set(tr.x, tr.y);
        entry.view.visible = e.visible;
      }
      for (const [id, entry] of maps) {
        if (seenMaps.has(id)) continue;
        entry.view.destroy({ children: true });
        maps.delete(id);
      }

      // Câmera calculada por tick (mesmo relógio do alvo) e interpolada com o mesmo alpha:
      // alvo e câmera saem dos mesmos dois instantes, então a distância entre eles não tem ruído.
      // Pós-processamento: uma passada por entidade visível com PostEffect, em ordem de `order` e id.
      const posts = world.query(PostEffect).filter((e) => e.visible).map((e) => ({ id: e.id, pe: e.read(PostEffect) }))
        .sort((a, b) => a.pe.order - b.pe.order || (a.id < b.id ? -1 : 1));
      const key = posts.map((p) => `${p.id}:${p.pe.shader}`).join('|');
      if (key !== postKey) {
        for (const fx of postFx) fx.filter.destroy();
        postFx = posts.map((p) => makeFx(p.pe, `${p.id}.PostEffect`));
        app.stage.filterArea = app.screen;
        app.stage.filters = postFx.length ? postFx.map((fx) => fx.filter) : null;
        postKey = key;
      }
      posts.forEach((p, i) => { postFx[i]!.uniforms = p.pe.uniforms; });

      const cam = world.query(Camera2D)[0];
      if (!cam) { scene.position.set(0, 0); scene.scale.set(1); camCurr = camPrev = null; listen = { kind: '2d', x: opts.width / 2, y: opts.height / 2, halfWidth: opts.width / 2 }; updateFx(world); drawLabels(world, at); return; }
      const c = cam.read(Camera2D);
      const followed = c.follow && world.exists(c.follow) && world.entity(c.follow).has(Transform2D) ? world.entity(c.follow) : null;
      const fixed = cam.has(Transform2D) ? cam.read(Transform2D) : { x: opts.width / 2, y: opts.height / 2 };
      const targetNow = followed ? followed.read(Transform2D) : fixed;
      const targetPrev = followed ? (prevPos.get(followed.id) ?? targetNow) : targetNow;
      const vel = followed?.has(RigidBody2D) ? followed.read(RigidBody2D).velocity : { x: 0, y: 0 };
      const view = { width: opts.width, height: opts.height };
      if (!camCurr) {
        camPrev = camCurr = cameraStart(c, targetNow, view);
        camFrame = world.frame;
      }
      const ticks = Math.min(world.frame - camFrame, 8);
      for (let i = 0; i < ticks; i++) {
        camPrev = camCurr;
        camCurr = cameraStep(c, camCurr, i < ticks - 1 ? targetPrev : targetNow, vel, world.dt, view);
      }
      camFrame = world.frame;
      const camera = { x: camPrev!.x + (camCurr.x - camPrev!.x) * alpha, y: camPrev!.y + (camCurr.y - camPrev!.y) * alpha };
      listen = { kind: '2d', x: camera.x, y: camera.y, halfWidth: opts.width / 2 / c.zoom };
      // Shake: soma dos tremores ativos, decaindo até o fim de cada um.
      let shake = 0;
      for (let i = shakes.length - 1; i >= 0; i--) {
        const left = shakes[i]!.until - clock;
        if (left <= 0) { shakes.splice(i, 1); continue; }
        shake += shakes[i]!.amount * (left / shakes[i]!.seconds);
      }
      const sx = shake ? (Math.random() * 2 - 1) * shake : 0; // visual só: não toca a simulação
      const sy = shake ? (Math.random() * 2 - 1) * shake : 0;
      scene.scale.set(c.zoom);
      scene.position.set(opts.width / 2 - (camera.x + sx) * c.zoom, opts.height / 2 - (camera.y + sy) * c.zoom);
      if (opts.pixelPerfect) scene.position.set(Math.round(scene.position.x), Math.round(scene.position.y));
      updateFx(world);
      drawLabels(world, at);
    },
    destroy() {
      labels.destroy();
      app.destroy(true, { children: true });
    },
  };
}

function uiVisibleEntity(world: World, id: string): boolean {
  return world.exists(id) && world.entity(id).visible;
}
