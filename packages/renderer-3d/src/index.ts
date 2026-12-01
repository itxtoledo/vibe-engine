/**
 * Renderer 3D com Babylon.js (ADR-0006). Só lê o world: Mesh, Model, BlockGrid,
 * Light3D, Camera3D e Animator. Câmera por tick, interpolada com o mesmo alpha
 * do alvo (regra do RFC-001 §16). Browser only.
 */
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { UniversalCamera } from '@babylonjs/core/Cameras/universalCamera.js';
import { Vector2, Vector3, Vector4, Quaternion, Matrix } from '@babylonjs/core/Maths/math.vector.js';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight.js';
import { PointLight } from '@babylonjs/core/Lights/pointLight.js';
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator.js';
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder.js';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder.js';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder.js';
import { CreateCapsule } from '@babylonjs/core/Meshes/Builders/capsuleBuilder.js';
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial.js';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js';
import type { BaseTexture } from '@babylonjs/core/Materials/Textures/baseTexture.js';
import { PostProcess } from '@babylonjs/core/PostProcesses/postProcess.js';
import { ShaderStore } from '@babylonjs/core/Engines/shaderStore.js';
import '@babylonjs/core/Shaders/ShadersInclude/bonesDeclaration.js'; // side effect: includes do vertex de superfície (esqueleto)
import '@babylonjs/core/Shaders/ShadersInclude/bonesVertex.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Mesh as BMesh } from '@babylonjs/core/Meshes/mesh.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { AnimationGroup } from '@babylonjs/core/Animations/animationGroup.js';
import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader.js';
import type { AssetContainer } from '@babylonjs/core/assetContainer.js';
import '@babylonjs/loaders/glTF/index.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import '@babylonjs/core/Culling/ray.js'; // side effect: scene.createPickingRay (screenToWorld)
import { PostEffect, SHADER_PRESETS, colorToVec4, compileGlsl, shaderUseProblem, uniformValues, type ShaderDef, type ShaderOrigin, type World } from '@vibe-engine/core';
import { Animator, BlockGrid, Camera3D, Label3D, Light3D, Mesh, MeshShader, Model, Transform3D } from '@vibe-engine/3d';
import { camera3Step, type Cam3 } from './camera.ts';
import { createLabelLayer } from './labels.ts';
import { MESH_UNIFORMS, MESH_VERTEX, meshFragmentPrelude, meshVertexPrelude, postPrelude } from './shader.ts';

export { camera3Step } from './camera.ts';

export interface Renderer3DOptions {
  parent: HTMLElement;
  width: number;
  height: number;
  background?: string;
  /** id → URL dos modelos (`assetUrls(import.meta.glob('./assets/**\/*.glb', ...))`). */
  assets?: Record<string, string>;
  /** Shaders do projeto (`*.shader.ts`) e de onde vieram (erro de compilação com arquivo e linha). Os presets já vêm. */
  shaders?: { defs: ShaderDef[]; origins: Record<string, ShaderOrigin> };
}

export interface Renderer3D {
  render(world: World, alpha?: number): void;
  beforeTick(world: World): void;
  /** Ponto do mundo sob o mouse, no plano horizontal y = `planeY` (mira em shooters). */
  screenToWorld(clientX: number, clientY: number, planeY?: number): { x: number; y: number; z: number } | null;
  /** Ouvinte do áudio posicional: posição e direção da câmera do último frame (null sem Camera3D). Coordenadas do mundo. */
  listener(): { kind: '3d'; position: { x: number; y: number; z: number }; forward: { x: number; y: number; z: number } } | null;
  readonly canvas: HTMLCanvasElement;
  destroy(): void;
}

const hex = (c: string) => Color3.FromHexString(c.slice(0, 7));

export async function createRenderer3D(opts: Renderer3DOptions): Promise<Renderer3D> {
  const canvas = document.createElement('canvas');
  canvas.width = opts.width;
  canvas.height = opts.height;
  canvas.style.cssText = `display:block;width:${opts.width}px;height:${opts.height}px`;
  opts.parent.appendChild(canvas);
  const engine = new Engine(canvas, true, { preserveDrawingBuffer: true, stencil: true });
  const scene = new Scene(engine);
  // O jogo não usa o picking do Babylon (input vem do runtime): sem raycast a cada movimento do mouse.
  scene.skipPointerMovePicking = true;
  scene.skipPointerDownPicking = true;
  scene.skipPointerUpPicking = true;
  const bg = hex(opts.background ?? '#cfe9f6');
  scene.clearColor = new Color4(bg.r, bg.g, bg.b, 1);
  const camera = new UniversalCamera('camera', new Vector3(0, 5, -10), scene);
  camera.minZ = 0.05;

  const containers = new Map<string, AssetContainer>();
  await Promise.all(Object.entries(opts.assets ?? {}).map(async ([id, url]) => containers.set(id, await LoadAssetContainerAsync(url, scene, { pluginExtension: '.glb' }))));

  type View = { node: TransformNode; key: string; meshes: AbstractMesh[]; groups: AnimationGroup[]; clip: string };
  const views = new Map<string, View>();
  const grids = new Map<string, { meshes: BMesh[]; key: string }>();
  const lights = new Map<string, { light: HemisphericLight | DirectionalLight | PointLight; key: string; shadows: ShadowGenerator | null }>();
  const materials = new Map<string, StandardMaterial>();
  const material = (color: string, emissive = '#000000', roughness = 0.8) => {
    const key = `${color}|${emissive}|${roughness}`;
    let m = materials.get(key);
    if (!m) {
      m = new StandardMaterial(key, scene);
      m.diffuseColor = hex(color);
      m.emissiveColor = hex(emissive);
      m.specularColor = new Color3(1, 1, 1).scale((1 - roughness) * 0.4);
      materials.set(key, m);
    }
    return m;
  };

  const unlit = new Map<string, StandardMaterial>();
  const unlitMaterial = (color: string, texture: BaseTexture | null = null) => {
    const key = `${color}|${texture?.uniqueId ?? ''}`;
    let m = unlit.get(key);
    if (!m) {
      m = new StandardMaterial(`unlit:${key}`, scene);
      m.disableLighting = true;
      m.emissiveColor = hex(color);
      if (texture) m.emissiveTexture = texture;
      unlit.set(key, m);
    }
    return m;
  };

  // Shaders (#125): GLSL ES 3.0 (ADR-0010). Compila antes no WebGL2 só para ler o log com arquivo e linha.
  const shaders: Record<string, ShaderDef> = { ...SHADER_PRESETS, ...Object.fromEntries((opts.shaders?.defs ?? []).map((d) => [d.id, d])) };
  const gl = canvas.getContext('webgl2'); // o mesmo contexto que o Babylon criou
  const checked = new Set<string>();
  const check = (def: ShaderDef) => {
    if (checked.has(def.id) || !gl) return;
    const origin = opts.shaders?.origins[def.id];
    if (def.kind === 'mesh') {
      compileGlsl(gl, 'vertex', meshVertexPrelude(def), def.vertex ?? MESH_VERTEX, def, origin);
      compileGlsl(gl, 'fragment', meshFragmentPrelude(def), def.fragment, def, origin);
    } else compileGlsl(gl, 'fragment', postPrelude(def), def.fragment, def, origin);
    checked.add(def.id);
  };
  for (const d of opts.shaders?.defs ?? []) check(d); // erro de compilação aparece ao abrir o jogo
  const use = (u: { shader: string; uniforms: Record<string, unknown> }, kind: 'filter' | 'mesh', who: string) => {
    const problem = shaderUseProblem(shaders, u, kind, who);
    if (problem) throw new Error(`renderer-3d: ${problem.message}`);
    const def = shaders[u.shader]!;
    check(def);
    return def;
  };
  type Setter = { float(n: string, v: number): void; int(n: string, v: number): void; vec(n: string, v: number[]): void };
  const setUniforms = (set: Setter, def: ShaderDef, values: Record<string, unknown>) => {
    for (const [n, v] of Object.entries(uniformValues(def, values))) {
      if (Array.isArray(v)) set.vec(n, v);
      else if (def.uniforms[n]!.kind === 'int') set.int(n, v);
      else set.float(n, v);
    }
  };
  const white = RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, scene);
  /** Materiais de shader por entidade (uniforms por entidade). */
  const meshFx = new Map<string, { def: ShaderDef; mats: ShaderMaterial[]; uniforms: Record<string, unknown> }>();
  const shaderMaterial = (def: ShaderDef, name: string, color: number[], texture: BaseTexture | null) => {
    const m = new ShaderMaterial(name, scene, { vertexSource: `${meshVertexPrelude(def)}\n${def.vertex ?? MESH_VERTEX}`, fragmentSource: `${meshFragmentPrelude(def)}\n${def.fragment}` }, {
      attributes: ['position', 'normal', 'uv'],
      uniforms: [...MESH_UNIFORMS, ...Object.keys(def.uniforms).filter((n) => n !== 'time')],
      samplers: ['uTexture'],
    });
    m.setVector4('uColor', new Vector4(color[0], color[1], color[2], color[3]));
    m.setTexture('uTexture', texture ?? white);
    return m;
  };
  /** Cor e textura do material original (glTF: PBR; outros: Standard). */
  const baseOf = (mat: unknown): { color: number[]; texture: BaseTexture | null } => {
    const m = mat as { albedoColor?: Color3; diffuseColor?: Color3; albedoTexture?: BaseTexture | null; diffuseTexture?: BaseTexture | null; alpha?: number } | null;
    const c = m?.albedoColor ?? m?.diffuseColor ?? new Color3(1, 1, 1);
    return { color: [c.r, c.g, c.b, m?.alpha ?? 1], texture: m?.albedoTexture ?? m?.diffuseTexture ?? null };
  };
  const vecSetter = (m: ShaderMaterial): Setter => ({
    float: (n, v) => m.setFloat(n, v),
    int: (n, v) => m.setInt(n, v),
    vec: (n, v) => (v.length === 2 ? m.setVector2(n, new Vector2(v[0], v[1])) : v.length === 3 ? m.setVector3(n, new Vector3(v[0], v[1], v[2])) : m.setVector4(n, new Vector4(v[0], v[1], v[2], v[3]))),
  });
  let posts: Array<{ pp: PostProcess; def: ShaderDef; uniforms: Record<string, unknown> }> = [];
  let postKey = '';
  let simTime = 0;

  let prevPos = new Map<string, { p: Vector3; r: Quaternion }>();
  let prevOff = new Map<string, { x: number; y: number; z: number }>();
  const snapshot = (world: World) => {
    const out = new Map<string, { p: Vector3; r: Quaternion }>();
    for (const e of world.query(Transform3D)) { const t = e.read(Transform3D); out.set(e.id, { p: new Vector3(t.position.x, t.position.y, t.position.z), r: new Quaternion(t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w) }); }
    return out;
  };
  const at = (world: World, id: string, t: typeof Transform3D.Type, alpha: number) => {
    const b = { p: new Vector3(t.position.x, t.position.y, t.position.z), r: new Quaternion(t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w) };
    const a = prevPos.get(id);
    const p = !a || Vector3.Distance(a.p, b.p) > 4 ? b : { p: Vector3.Lerp(a.p, b.p, alpha), r: Quaternion.Slerp(a.r, b.r, alpha) }; // salto grande: teletransporte
    // Correção da rede: o cliente de rede a diminui a cada tick; aqui só interpola entre ticks.
    const ob = world.visualOffsets.get(id);
    const oa = prevOff.get(id);
    if (oa || ob) p.p = p.p.add(Vector3.Lerp(new Vector3(oa?.x ?? 0, oa?.y ?? 0, oa?.z ?? 0), new Vector3(ob?.x ?? 0, ob?.y ?? 0, ob?.z ?? 0), alpha));
    return p;
  };
  let camPrev: Cam3 | null = null;
  let camCurr: Cam3 | null = null;
  let listen: ReturnType<Renderer3D['listener']> = null;
  let camFrame = 0;

  const labels = createLabelLayer(opts.parent, canvas, opts.width);
  const shadowCasters = () => [...views.values()].flatMap((v) => v.meshes);

  return {
    canvas,
    listener: () => listen,
    beforeTick(world) { prevPos = snapshot(world); prevOff = new Map([...world.visualOffsets].map(([id, o]) => [id, { ...o }])); },
    screenToWorld(clientX, clientY, planeY = 0) {
      const rect = canvas.getBoundingClientRect();
      const ray = scene.createPickingRay(((clientX - rect.left) * opts.width) / rect.width, ((clientY - rect.top) * opts.height) / rect.height, Matrix.Identity(), camera);
      if (Math.abs(ray.direction.y) < 1e-6) return null;
      const t = (planeY - ray.origin.y) / ray.direction.y;
      if (t < 0) return null;
      const p = ray.origin.add(ray.direction.scale(t));
      return { x: p.x, y: p.y, z: p.z };
    },
    render(world, alpha = 1) {
      const seen = new Set<string>();
      for (const e of world.query(Transform3D)) {
        const hasMesh = e.has(Mesh);
        const hasModel = e.has(Model);
        if (!hasMesh && !hasModel) continue;
        seen.add(e.id);
        const custom = e.has(MeshShader) ? e.read(MeshShader) : null;
        const key = `${hasModel ? `model:${e.read(Model).asset}:${e.read(Model).material}` : `mesh:${JSON.stringify(e.read(Mesh))}`}|${custom?.shader ?? ''}`;
        let v = views.get(e.id);
        if (!v || v.key !== key) {
          if (v) { v.node.dispose(); for (const g of v.groups) g.dispose(); }
          for (const m of meshFx.get(e.id)?.mats ?? []) m.dispose();
          meshFx.delete(e.id);
          const node = new TransformNode(e.id, scene);
          node.rotationQuaternion = Quaternion.Identity();
          let meshes: AbstractMesh[] = [];
          let groups: AnimationGroup[] = [];
          if (hasModel) {
            const m = e.read(Model);
            const container = containers.get(m.asset);
            if (!container) throw new Error(`renderer-3d: entity '${e.id}' uses model '${m.asset}', which was not given in assets`);
            const inst = container.instantiateModelsToScene((n) => `${e.id}:${n}`, false);
            // Compõe com o __root__ do loader glTF (giro de 180° e z = -1 da troca de mão): sobrescrever espelha o modelo.
            for (const root of inst.rootNodes as TransformNode[]) { root.parent = node; root.position.addInPlace(new Vector3(m.offset.x, m.offset.y, m.offset.z)); root.scaling.scaleInPlace(m.scale); }
            meshes = inst.rootNodes.flatMap((n) => (n as TransformNode).getChildMeshes(false));
            groups = inst.animationGroups;
            // instantiateModelsToScene renomeia os grupos com o prefixo; o clipe usa o nome do arquivo.
            groups.forEach((g, i) => { g.name = container.animationGroups[i]?.name ?? g.name; });
            for (const g of groups) { g.stop(); g.enableBlending = true; }
            // Material trocado: shader próprio ou toon (um por submalha, com a cor/textura dela) ou unlit.
            const kind = custom ? custom.shader : m.material;
            if (kind === 'unlit') for (const mesh of meshes) { const b = baseOf(mesh.material); mesh.material = unlitMaterial(Color3.FromArray(b.color).toHexString(), b.texture); }
            else if (kind) {
              const def = use(custom ?? { shader: 'toon', uniforms: {} }, 'mesh', `${e.id}.${custom ? 'MeshShader' : 'Model'}`);
              const mats = meshes.map((mesh, i) => { const b = baseOf(mesh.material); const sm = shaderMaterial(def, `${e.id}:${def.id}:${i}`, b.color, b.texture); mesh.material = sm; return sm; });
              meshFx.set(e.id, { def, mats, uniforms: custom?.uniforms ?? {} });
            }
          } else {
            const mesh = e.read(Mesh);
            const s = mesh.size;
            const b = mesh.primitive === 'sphere' ? CreateSphere(e.id, { diameterX: s.x, diameterY: s.y, diameterZ: s.z, segments: 16 }, scene)
              : mesh.primitive === 'cylinder' ? CreateCylinder(e.id, { height: s.y, diameter: s.x }, scene)
              : mesh.primitive === 'capsule' ? CreateCapsule(e.id, { height: s.y, radius: s.x / 2 }, scene)
              : mesh.primitive === 'plane' ? CreateGround(e.id, { width: s.x, height: s.z }, scene)
              : CreateBox(e.id, { width: s.x, height: s.y, depth: s.z }, scene);
            if (custom || mesh.material === 'toon') {
              const def = use(custom ?? { shader: 'toon', uniforms: {} }, 'mesh', `${e.id}.${custom ? 'MeshShader' : 'Mesh'}`);
              const m = shaderMaterial(def, `${e.id}:${def.id}`, colorToVec4(mesh.color), null);
              b.material = m;
              meshFx.set(e.id, { def, mats: [m], uniforms: custom?.uniforms ?? {} });
            } else b.material = mesh.material === 'unlit' ? unlitMaterial(mesh.color) : material(mesh.color, mesh.emissive, mesh.roughness);
            b.parent = node;
            b.receiveShadows = true;
            meshes = [b];
          }
          v = { node, key, meshes, groups, clip: '' };
          views.set(e.id, v);
        }
        const p = at(world, e.id, e.read(Transform3D), alpha);
        const tr = e.read(Transform3D);
        v.node.position.copyFrom(p.p);
        v.node.rotationQuaternion!.copyFrom(p.r);
        v.node.scaling.set(tr.scale.x, tr.scale.y, tr.scale.z);
        v.node.setEnabled(e.visible && !world.visualHidden.has(e.id));
        const fx = meshFx.get(e.id);
        if (fx && custom) fx.uniforms = custom.uniforms;
        // Animator: troca de clipe com transição (blending do Babylon).
        if (e.has(Animator) && v.groups.length) {
          const an = e.read(Animator);
          if (an.clip !== v.clip) {
            const next = v.groups.find((g) => g.name === an.clip);
            if (an.clip && !next) throw new Error(`renderer-3d: '${e.id}' plays clip '${an.clip}', which the model does not have (has: ${v.groups.map((g) => g.name).join(', ')})`);
            for (const g of v.groups) { g.blendingSpeed = an.fade > 0 ? Math.min(1, 1 / (an.fade * 60)) : 1; if (g !== next) g.stop(); }
            next?.start(an.loop, an.speed);
            v.clip = an.clip;
          }
          for (const g of v.groups) if (g.isPlaying) g.speedRatio = an.speed;
        }
      }
      for (const [id, v] of views) if (!seen.has(id)) { v.node.dispose(); for (const g of v.groups) g.dispose(); views.delete(id); for (const m of meshFx.get(id)?.mats ?? []) m.dispose(); meshFx.delete(id); }

      // Grades de blocos: uma malha por cor da paleta, com thin instances (barato para milhares de blocos).
      const seenGrids = new Set<string>();
      for (const e of world.query(Transform3D, BlockGrid)) {
        seenGrids.add(e.id);
        const g = e.read(BlockGrid);
        const key = `${g.version}:${g.width}x${g.depth}x${g.height}:${g.cellSize}:${JSON.stringify(g.palette)}`;
        let entry = grids.get(e.id);
        if (!entry || entry.key !== key) {
          for (const m of entry?.meshes ?? []) m.dispose();
          const origin = e.read(Transform3D).position;
          const meshes = g.palette.map((pal, index) => {
            const box = CreateBox(`${e.id}:${index}`, { size: g.cellSize }, scene);
            box.material = material(pal.color);
            box.receiveShadows = true;
            const mats: number[] = [];
            g.cells.forEach((v, i) => {
              if (v !== index) return;
              const x = i % g.width;
              const z = Math.floor(i / g.width) % g.depth;
              const y = Math.floor(i / (g.width * g.depth));
              mats.push(...Matrix.Translation(origin.x + (x + 0.5) * g.cellSize, origin.y + (y + 0.5) * g.cellSize, origin.z + (z + 0.5) * g.cellSize).toArray());
            });
            if (mats.length) box.thinInstanceSetBuffer('matrix', new Float32Array(mats), 16);
            else box.setEnabled(false);
            return box;
          });
          entry = { meshes, key };
          grids.set(e.id, entry);
        }
      }
      for (const [id, entry] of grids) if (!seenGrids.has(id)) { for (const m of entry.meshes) m.dispose(); grids.delete(id); }

      // Luzes.
      const seenLights = new Set<string>();
      for (const e of world.query(Light3D)) {
        seenLights.add(e.id);
        const l = e.read(Light3D);
        const key = l.kind;
        let entry = lights.get(e.id);
        if (!entry || entry.key !== key) {
          entry?.light.dispose();
          entry?.shadows?.dispose();
          const light = l.kind === 'ambient' ? new HemisphericLight(e.id, new Vector3(0, 1, 0), scene) : l.kind === 'point' ? new PointLight(e.id, Vector3.Zero(), scene) : new DirectionalLight(e.id, new Vector3(l.direction.x, l.direction.y, l.direction.z), scene);
          let shadows: ShadowGenerator | null = null;
          if (light instanceof DirectionalLight && l.shadows) {
            light.position = new Vector3(-l.direction.x * 30, -l.direction.y * 30, -l.direction.z * 30);
            shadows = new ShadowGenerator(2048, light);
            shadows.usePercentageCloserFiltering = true;
          }
          entry = { light, key, shadows };
          lights.set(e.id, entry);
        }
        entry.light.diffuse = hex(l.color);
        entry.light.intensity = l.intensity;
        if (entry.light instanceof PointLight && e.has(Transform3D)) { const p = e.read(Transform3D).position; entry.light.position.set(p.x, p.y, p.z); entry.light.range = l.range; }
        if (entry.shadows) { const casters = shadowCasters(); entry.shadows.getShadowMap()!.renderList = casters; }
      }
      for (const [id, entry] of lights) if (!seenLights.has(id)) { entry.light.dispose(); entry.shadows?.dispose(); lights.delete(id); }

      // Câmera por tick, interpolada com o alpha do alvo.
      const cam = world.query(Camera3D)[0];
      if (cam) {
        const c = cam.read(Camera3D);
        const followed = c.follow && world.exists(c.follow) && world.entity(c.follow).has(Transform3D) ? world.entity(c.follow) : null;
        const targetNow = followed ? followed.read(Transform3D).position : cam.has(Transform3D) ? cam.read(Transform3D).position : { x: 0, y: 0, z: 0 };
        const prev = followed ? prevPos.get(followed.id)?.p : undefined;
        const targetPrev = prev ? { x: prev.x, y: prev.y, z: prev.z } : targetNow;
        if (!camCurr) { camPrev = camCurr = camera3Step(c, null, targetNow, world.dt); camFrame = world.frame; }
        const ticks = Math.min(world.frame - camFrame, 8);
        for (let i = 0; i < ticks; i++) { camPrev = camCurr; camCurr = camera3Step(c, camCurr, i < ticks - 1 ? targetPrev : targetNow, world.dt); }
        camFrame = world.frame;
        const pos = { x: camPrev!.x + (camCurr.x - camPrev!.x) * alpha, y: camPrev!.y + (camCurr.y - camPrev!.y) * alpha, z: camPrev!.z + (camCurr.z - camPrev!.z) * alpha };
        const look = followed ? at(world, followed.id, followed.read(Transform3D), alpha).p : new Vector3(targetNow.x, targetNow.y, targetNow.z);
        camera.position.set(pos.x, pos.y, pos.z);
        camera.fov = (c.fov * Math.PI) / 180;
        const target = new Vector3(look.x + c.lookOffset.x, look.y + c.lookOffset.y, look.z + c.lookOffset.z);
        camera.setTarget(target);
        const f = target.subtract(camera.position).normalize();
        listen = { kind: '3d', position: pos, forward: { x: f.x, y: f.y, z: f.z } };
      } else listen = null;
      // Uniforms dos shaders de superfície: tempo de simulação, luz (primeira direcional + ambientes) e câmera.
      simTime = world.frame * world.dt;
      if (meshFx.size) {
        const lightDir = new Vector3(0, 1, 0);
        let lightColor = new Vector3(0, 0, 0);
        const ambient = new Vector3(0, 0, 0);
        let sun = false;
        for (const e of world.query(Light3D)) {
          const l = e.read(Light3D);
          const c = colorToVec4(l.color);
          const rgb = new Vector3(c[0]! * l.intensity, c[1]! * l.intensity, c[2]! * l.intensity);
          if (l.kind === 'ambient') ambient.addInPlace(rgb);
          else if (l.kind === 'directional' && !sun) { sun = true; lightDir.set(-l.direction.x, -l.direction.y, -l.direction.z); lightDir.normalize(); lightColor = rgb; }
        }
        for (const fx of meshFx.values()) for (const m of fx.mats) {
          m.setFloat('time', simTime);
          m.setVector3('uLightDir', lightDir);
          m.setVector3('uLightColor', lightColor);
          m.setVector3('uAmbient', ambient);
          m.setVector3('uCameraPos', camera.position);
          setUniforms(vecSetter(m), fx.def, fx.uniforms);
        }
      }

      // Pós-processamento: uma passada por entidade visível com PostEffect, em ordem de `order` e id.
      const effects = world.query(PostEffect).filter((e) => e.visible).map((e) => ({ id: e.id, pe: e.read(PostEffect) }))
        .sort((a, b) => a.pe.order - b.pe.order || (a.id < b.id ? -1 : 1));
      const postNow = effects.map((p) => `${p.id}:${p.pe.shader}`).join('|');
      if (postNow !== postKey) {
        for (const p of posts) p.pp.dispose(camera);
        posts = effects.map((p) => {
          const def = use(p.pe, 'filter', `${p.id}.PostEffect`);
          const name = `vibe_${def.id.replace(/-/g, '_')}`;
          ShaderStore.ShadersStore[`${name}FragmentShader`] = `${postPrelude(def)}\n${def.fragment}`;
          const entry = { pp: new PostProcess(`post:${p.id}`, name, ['time', 'uTexel', 'uScreen', ...Object.keys(def.uniforms).filter((n) => n !== 'time')], ['textureSampler'], 1, camera), def, uniforms: p.pe.uniforms };
          entry.pp.onApply = (effect) => {
            effect.setFloat('time', simTime);
            effect.setFloat2('uTexel', 1 / entry.pp.width, 1 / entry.pp.height);
            effect.setFloat2('uScreen', entry.pp.width, entry.pp.height);
            setUniforms({ float: (n, v) => effect.setFloat(n, v), int: (n, v) => effect.setInt(n, v), vec: (n, v) => (v.length === 2 ? effect.setFloat2(n, v[0]!, v[1]!) : v.length === 3 ? effect.setFloat3(n, v[0]!, v[1]!, v[2]!) : effect.setFloat4(n, v[0]!, v[1]!, v[2]!, v[3]!)) }, entry.def, entry.uniforms);
          };
          return entry;
        });
        postKey = postNow;
      }
      effects.forEach((p, i) => { posts[i]!.uniforms = p.pe.uniforms; });
      scene.render();
      // Rótulos (Label3D): o ponto interpolado + offset projetado na tela; atrás da câmera, não aparece.
      labels.begin();
      const viewport = camera.viewport.toGlobal(opts.width, opts.height);
      for (const e of world.query(Transform3D, Label3D)) {
        const l = e.read(Label3D);
        if (!e.visible || world.visualHidden.has(e.id) || !l.text) continue;
        const p = at(world, e.id, e.read(Transform3D), alpha).p.add(new Vector3(l.offset.x, l.offset.y, l.offset.z));
        const s = Vector3.Project(p, Matrix.Identity(), scene.getTransformMatrix(), viewport);
        if (s.z < 0 || s.z > 1) continue;
        labels.draw(e.id, l, s.x, s.y, l.owner !== '' && l.owner === world.localPlayer);
      }
      labels.end();
    },
    destroy() {
      labels.destroy();
      engine.dispose();
      canvas.remove();
    },
  };
}
