/**
 * Componentes 3D (sem Babylon nem Rapier: rodam headless e systems escrevem
 * neles). Metros, y para cima, rotação em quaternion.
 */
import { defineComponent, defineEvent, t, uniformsField, type ComponentDef, type World } from '@vibe-engine/core';

export const Transform3D = defineComponent('Transform3D', {
  position: t.vec3({ doc: 'metros, y para cima' }),
  rotation: t.quat(),
  scale: t.vec3({ default: { x: 1, y: 1, z: 1 } }),
});

export const RigidBody3D = defineComponent('RigidBody3D', {
  type: t.enum(['dynamic', 'kinematic', 'fixed'] as const, { default: 'dynamic' }),
  velocity: t.vec3({ doc: 'm/s' }),
  angularVelocity: t.vec3({ doc: 'rad/s' }),
  gravityScale: t.number({ default: 1 }),
  lockRotation: t.boolean({ default: true, doc: 'personagens não tombam' }),
  ccd: t.boolean(),
});

const ColliderBase = defineComponent('Collider3D', {
  shape: t.enum(['box', 'sphere', 'capsule'] as const, { default: 'box' }),
  size: t.vec3({ default: { x: 1, y: 1, z: 1 }, doc: 'box: largura, altura, profundidade (m)' }),
  radius: t.number({ default: 0.5, min: 0 }),
  height: t.number({ default: 1.8, min: 0, doc: 'capsule: altura total (m)' }),
  offset: t.vec3(),
  trigger: t.boolean(),
  friction: t.number({ default: 0.5, min: 0 }),
  restitution: t.number({ min: 0 }),
  density: t.number({ default: 1, min: 0 }),
});
type ColliderInit = Partial<typeof ColliderBase.Type>;

/** `Collider3D.box({ size })`, `.sphere({ radius })`, `.capsule({ radius, height })`. */
export const Collider3D = Object.assign(ColliderBase, {
  box: (o: Omit<ColliderInit, 'shape'> = {}) => ColliderBase({ ...o, shape: 'box' }),
  sphere: (o: Omit<ColliderInit, 'shape'> = {}) => ColliderBase({ ...o, shape: 'sphere' }),
  capsule: (o: Omit<ColliderInit, 'shape'> = {}) => ColliderBase({ ...o, shape: 'capsule' }),
});

/** Tag posta e tirada pela física: o corpo está apoiado em algo sólido. */
export const Grounded3D = defineComponent('Grounded3D', {});

/** Malha primitiva com material simples. */
export const Mesh = defineComponent('Mesh', {
  primitive: t.enum(['box', 'sphere', 'cylinder', 'capsule', 'plane'] as const, { default: 'box' }),
  size: t.vec3({ default: { x: 1, y: 1, z: 1 } }),
  color: t.color({ default: '#bdbdbd' }),
  roughness: t.number({ default: 0.8, min: 0, max: 1 }),
  metalness: t.number({ min: 0, max: 1 }),
  emissive: t.color({ default: '#000000' }),
  castShadows: t.boolean({ default: true }),
  /** `standard` (com luz e sombra), `unlit` (só a cor) ou `toon` (luz em faixas). Shader próprio: `MeshShader`. */
  material: t.enum(['standard', 'unlit', 'toon'] as const, { default: 'standard' }),
});

/** Modelo GLB/glTF (`assets/models/x.glb` → `'models/x'`). */
export const Model = defineComponent('Model', {
  asset: t.asset('model'),
  offset: t.vec3({ doc: 'deslocamento do modelo em relação ao Transform3D' }),
  scale: t.number({ default: 1, min: 0 }),
  castShadows: t.boolean({ default: true }),
  /** `''` mantém os materiais do arquivo; `unlit` ou `toon` trocam todos, usando a cor e a textura de cada um. */
  material: t.enum(['', 'unlit', 'toon'] as const, { default: '' }),
});

/**
 * Shader próprio na superfície de um `Mesh` ou `Model` (#125): um shader `kind: 'mesh'`
 * (`toon` ou um `*.shader.ts`). Sobrepõe `material`. Systems escrevem os uniforms; o renderer só lê.
 */
export const MeshShader = defineComponent('MeshShader', {
  shader: t.string({ doc: "id de um shader 'mesh' (preset ou *.shader.ts)" }),
  uniforms: uniformsField(),
});

/**
 * Texto no mundo que segue a entidade, sempre de frente para a câmera. Estado
 * (testável headless e sincronizado pela rede); o renderer projeta o ponto
 * Transform3D + `offset` na tela e desenha o texto ali, na fonte do tema da UI.
 */
export const Label3D = defineComponent('Label3D', {
  text: t.string(),
  offset: t.vec3({ default: { x: 0, y: 2, z: 0 }, doc: 'm, relativo ao Transform3D' }),
  size: t.number({ default: 12, min: 1, unit: 'px', doc: 'tamanho do texto na tela (não escala com o zoom)' }),
  color: t.color({ default: '#1a1a1a' }),
  background: t.optional(t.color(), { doc: 'placa atrás do texto; null = sem placa' }),
  owner: t.string({ doc: "jogador dono (ex.: 'p1'): no cliente desse jogador, texto e placa trocam de cor" }),
});

/** Clipe do GLB tocando (estado de animação: testável e no snapshot). Trocar `clip` faz transição de `fade` s. */
export const Animator = defineComponent('Animator', {
  clip: t.string(),
  speed: t.number({ default: 1, min: 0 }),
  loop: t.boolean({ default: true }),
  fade: t.number({ default: 0.15, min: 0, unit: 's' }),
});

/** Câmera 3D: segue `follow` a `offset` (m) olhando para ele, ou fica parada no Transform3D. */
export const Camera3D = defineComponent('Camera3D', {
  follow: t.entity(),
  offset: t.vec3({ default: { x: 0, y: 4, z: -8 } }),
  lookOffset: t.vec3({ default: { x: 0, y: 1, z: 0 }, doc: 'ponto olhado, relativo ao alvo' }),
  fov: t.number({ default: 60, min: 1, max: 170, unit: 'graus' }),
  smoothing: t.number({ default: 0.1, min: 0, unit: 's' }),
}, { net: 'local' });

export const Light3D = defineComponent('Light3D', {
  kind: t.enum(['directional', 'ambient', 'point'] as const, { default: 'directional' }),
  color: t.color({ default: '#ffffff' }),
  intensity: t.number({ default: 1, min: 0 }),
  direction: t.vec3({ default: { x: -0.5, y: -1, z: 0.5 }, doc: 'directional' }),
  range: t.number({ default: 10, min: 0, doc: 'point' }),
  shadows: t.boolean({ doc: 'directional: projeta sombras' }),
});

export interface ContactPayload { a: string; b: string }
// Mesmos ids do 2D: systems que leem contatos funcionam nas duas dimensões.
export const TriggerEnter = defineEvent<ContactPayload>('physics.trigger-enter');
export const TriggerExit = defineEvent<ContactPayload>('physics.trigger-exit');
export const CollisionEnter = defineEvent<ContactPayload & { normal: { x: number; y: number; z: number } }>('physics.collision-enter');
export const CollisionExit = defineEvent<ContactPayload>('physics.collision-exit');

/** No par do contato, a entidade que tem `component` primeiro. */
export function pairWith(world: World, hit: ContactPayload, component: ComponentDef<any>) {
  if (!world.exists(hit.a) || !world.exists(hit.b)) return null;
  const a = world.entity(hit.a);
  const b = world.entity(hit.b);
  if (a.has(component)) return [a, b] as const;
  if (b.has(component)) return [b, a] as const;
  return null;
}

/**
 * Grade de blocos (o Tilemap do 3D), com origem no Transform3D (canto mínimo).
 * Índice da célula: `x + z * width + y * width * depth` (y = camada, de baixo para cima).
 * Cada valor é um índice da `palette` (-1 = vazio). Blocos de camadas com `collides`
 * viram colisores (trechos em x juntados). `version` sobe quando os blocos mudam.
 */
export const BlockGrid = defineComponent('BlockGrid', {
  cellSize: t.number({ default: 1, min: 0.01, unit: 'm' }),
  width: t.int({ min: 0, doc: 'x' }),
  depth: t.int({ min: 0, doc: 'z (linhas do mapa)' }),
  height: t.int({ min: 0, doc: 'y (camadas do mapa)' }),
  cells: t.array(t.int({ min: -1 })),
  palette: t.array(t.object({ color: t.color({ default: '#bdbdbd' }), collides: t.boolean({ default: true }) })),
  version: t.int({ min: 0 }),
});

/** Trechos sólidos em x (para colisores juntados). */
export function blockRuns(g: typeof BlockGrid.Type): Array<{ x: number; y: number; z: number; length: number }> {
  if (g.cells.length !== g.width * g.depth * g.height) throw new Error(`BlockGrid has ${g.cells.length} cells, expected width × depth × height = ${g.width * g.depth * g.height}`);
  const solid = (x: number, y: number, z: number) => { const v = g.cells[x + z * g.width + y * g.width * g.depth] ?? -1; return v >= 0 && (g.palette[v]?.collides ?? true); };
  const out: Array<{ x: number; y: number; z: number; length: number }> = [];
  for (let y = 0; y < g.height; y++) for (let z = 0; z < g.depth; z++) {
    for (let x = 0; x < g.width; x++) {
      if (!solid(x, y, z)) continue;
      const start = x;
      while (x + 1 < g.width && solid(x + 1, y, z)) x++;
      out.push({ x: start, y, z, length: x - start + 1 });
    }
  }
  return out;
}
