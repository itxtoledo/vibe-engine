/**
 * Plugin do Vite usado por `vibe dev` e `vibe build` (#27, #29): sem `index.html`
 * e `main.ts` no projeto, gera os dois a partir do `vibe.config.ts` e da
 * descoberta por sufixo (as mesmas regras do `vibe run`). Se o projeto tiver o
 * próprio `index.html`, ele manda.
 */
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import type { Plugin } from 'vite';
import type { VibeConfig } from '@vibe-engine/core';
import { projectVersion } from './project.ts';

export const DEFAULT_NET_PORT = 8787;

const ENTRY = '/@vibe/entry.ts';
const RESOLVED = '\0vibe-entry.ts';
export const SERVER_ENTRY = '/@vibe/server.ts';
const SERVER_RESOLVED = '\0vibe-server.ts';

export function hasOwnHtml(root: string): boolean {
  return existsSync(join(root, 'index.html'));
}

export function entryCode(config: VibeConfig, root: string, mode: 'dev' | 'build' = 'dev'): string {
  const three = config.dimension === '3d';
  const input = config.input ? `/${relative(root, join(root, config.input)).replace(/\\/g, '/')}` : null;
  const physics = config.physics === false ? '' : three
    ? `import { createPhysics3D } from '@vibe-engine/3d';\nconst physics = (c) => { const g = c.physics?.gravity; return createPhysics3D(g ? { gravity: { x: g[0], y: g[1], z: g[2] ?? 0 } } : {}); };`
    : `import { createPhysics2D } from '@vibe-engine/2d';\nconst physics = (c) => { const g = c.physics?.gravity; return createPhysics2D({ ...(g ? { gravity: { x: g[0], y: g[1] } } : {}), ...(c.physics?.pixelsPerMeter ? { pixelsPerMeter: c.physics.pixelsPerMeter } : {}) }); };`;
  const renderer = three
    ? `import { createRenderer3D } from '@vibe-engine/renderer-3d';\nconst renderer = (o) => createRenderer3D({ parent: o.parent, width: o.width, height: o.height, assets: o.models, shaders: o.shaders, ...(o.background ? { background: o.background } : {}) });`
    : `import { createRenderer2D } from '@vibe-engine/renderer-2d';\nconst renderer = (o) => createRenderer2D({ parent: o.parent, width: o.width, height: o.height, assets: o.images, meta: o.meta, pixelPerfect: o.pixelPerfect, shaders: o.shaders, ...(o.background ? { background: o.background } : {}) });`;
  const hasRooms = existsSync(join(root, 'src')) && listTs(join(root, 'src')).some((f) => f.endsWith('.room.ts'));
  const p2p = config.net?.transport === 'p2p';
  // Sem servidor: a aba de quem cria a sala roda o RoomHub e os outros entram por código (pacote @vibe-engine/p2p, atyha).
  const p2pNet = p2p ? `import { defineRoom, netDebugLines } from '@vibe-engine/net';
import { connectP2p } from '@vibe-engine/p2p';
let netClient;
const found = Object.values(import.meta.glob('/src/**/*.room.ts', { eager: true, import: 'default' }));
async function connect(world) {
  // Como o servidor de produção: com *.room.ts, as salas do jogo; sem, uma sala única ('default') na cena inicial.
  const rooms = found.length ? found : [defineRoom('default', { scene: config.startScene ?? Object.keys(scenes)[0], maxPlayers: config.net.maxPlayers ?? 8 })];
  const createWorld = async (def, params) => {
    const w = new World({ seed: 1, tickRate: config.tickRate ?? 60, scenes, ...(input ? { input } : {}) });
${config.physics === false ? '' : '    w.setPhysics(await physics(config));\n'}    await w.start(def.scene, params);
    return w;
  };
  const p2p = await connectP2p(world, {
    app: config.net.p2p.app, ...(config.net.p2p.maxPeers ? { maxPeers: config.net.p2p.maxPeers } : {}), title: config.name ?? 'game', rooms, createWorld,
    version: ${JSON.stringify(projectVersion(root))}, tickRate: config.tickRate ?? 60, settings: netSettings(config),
    ...(config.startScene ? { lobbyScene: config.startScene } : {}), ...(found.length ? {} : { autoJoin: { type: 'default' } }),
    ...(config.net.rtc?.iceServers ? { iceServers: config.net.rtc.iceServers } : {}),
  });
  netClient = p2p.client;
  return () => { p2p.tick(); if (netClient.net?.rejected) throw new Error(netClient.net.rejected.message); };
}` : '';
  const net = p2p ? p2pNet : config.net ? `import { connectWebSocket, createRoomClient, netDebugLines } from '@vibe-engine/net';
const NET = { url: ${JSON.stringify(config.net.url ?? (mode === 'build' ? '/ws' : null))}, port: ${config.net.port ?? DEFAULT_NET_PORT}, version: ${JSON.stringify(projectVersion(root))} };
let netClient;
// transport 'webrtc': input e snapshots também por um canal WebRTC sem garantia (cai para o WebSocket se não abrir).
const WS = { timeoutMs: 1000, ...(config.net?.transport === 'webrtc' && globalThis.RTCPeerConnection ? { rtc: { RTCPeerConnection: globalThis.RTCPeerConnection, iceServers: (config.net.rtc?.iceServers ?? []).map((urls) => ({ urls })) } } : {}) };
// Multiplayer: o browser é cliente (predição + reconciliação); o servidor é o \`vibe serve\` (o vibe dev sobe junto).
async function connect(world) {
  // Build: o mesmo servidor serve a página e o WebSocket (/ws), atrás de HTTPS → wss. Dev: o vibe serve na porta do config.
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const url = !NET.url ? \`\${proto}://\${location.hostname}:\${NET.port}\` : NET.url.startsWith('/') ? \`\${proto}://\${location.host}\${NET.url}\` : NET.url;
  let last;
  for (let i = 0; i < 25; i++) { // o servidor pode estar reiniciando junto com a página
    try {
      // Com *.room.ts, a cena inicial é o lobby do jogo (eventos NetListRooms/NetJoinRoom); sem, entra direto na sala única.
      // Reconexão automática com o token; a sessão (sala + token) fica na aba: um F5 volta para a mesma sala.
      const key = \`vibe:\${config.name ?? 'game'}:session\`;
      const session = { load: () => { try { return JSON.parse(sessionStorage.getItem(key) ?? 'null'); } catch { return null; } }, save: (s) => s ? sessionStorage.setItem(key, JSON.stringify(s)) : sessionStorage.removeItem(key) };
      netClient = createRoomClient(world, await connectWebSocket(url, WS), { ...netSettings(config).client, version: NET.version, session, lobbyScene: config.startScene, reconnect: () => connectWebSocket(url, WS)${hasRooms ? '' : ", autoJoin: { type: 'default' }"} });
      return () => { netClient.tick(); if (netClient.net?.rejected) throw new Error(netClient.net.rejected.message); };
    } catch (err) { last = err; await new Promise((r) => setTimeout(r, 200)); }
  }
  throw last;
}` : '';
  const url = (ext: string) => `assetUrls(import.meta.glob('/assets/**/*.{${ext}}', { eager: true, query: '?url', import: 'default' }))`;
  return `// Gerado pelo vibe dev/build a partir do vibe.config.ts e de src/ (não editar: não existe em disco).
import config from '/vibe.config.ts';
import { assetMetas, assetUrls, netSettings${p2p ? ', World' : ''} } from '@vibe-engine/core';
import { bootGame } from '@vibe-engine/web';
${input ? `import input from '${input}';` : 'const input = undefined;'}
${physics}
${renderer}
${net}
const scenes = Object.fromEntries(Object.entries(import.meta.glob('/src/**/*.scene.ts', { eager: true, import: 'default' })).map(([f, d]) => [f.split('/').pop().slice(0, -'.scene.ts'.length), d]));
await bootGame({
  config, input, scenes, renderer, ${config.physics === false ? '' : 'physics, '}${config.net ? 'connect, debug: () => netDebugLines(netClient?.net?.stats, netClient?.net?.player), ' : ''}
  images: ${url('png,jpg,jpeg,webp')},
  sounds: ${url('wav,ogg,mp3')},
  models: ${url('glb,gltf')},
  fonts: ${url('woff2,ttf')},
  meta: assetMetas(import.meta.glob('/assets/**/*.meta.json', { eager: true, import: 'default' })),
  shaders: import.meta.glob('/src/**/*.shader.ts', { eager: true }),
  shaderSources: import.meta.glob('/src/**/*.shader.ts', { eager: true, query: '?raw', import: 'default' }),
});
${config.net ? 'globalThis.__vibe.net = netClient; // agentes: __vibe.net.phase, __vibe.net.net.stats, __vibe.net.net.player\n' : ''}if (import.meta.hot) import.meta.hot.on('vibe:reload', (d) => console.info(\`[vibe] \${d.file} changed: session restarted (seed 1, tick 0)\`));
`;
}

export function htmlCode(config: VibeConfig): string {
  const background = (config.render?.background ?? '#f4f4f2').replace(/[^#\w(),.% -]/g, '');
  const pixel = config.render?.scale === 'integer';
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${(config.name ?? 'game').replace(/[<&]/g, '')} · vibe-engine</title>
    <style>
      html, body { height: 100%; }
      /* O jogo ocupa a janela: o runtime escala #game mantendo a proporção; as sobras ficam na cor de fundo do jogo. */
      body { margin: 0; overflow: hidden; display: flex; align-items: center; justify-content: center; background: ${background}; font: 13px ui-monospace, monospace; color: #1a1a1a; }
      #game { position: relative; }
      #game canvas { display: block;${pixel ? ' image-rendering: pixelated;' : ''} }
    </style>
  </head>
  <body>
    <div id="game"></div>
    <script type="module" src="${ENTRY}"></script>
  </body>
</html>
`;
}

/** `config` é lido pela CLI (Node) antes de subir o Vite. */
export function vibePlugin(root: string, config: VibeConfig, hooks: { onCodeChange?: (file: string) => void; mode?: 'dev' | 'build' } = {}): Plugin {
  const own = hasOwnHtml(root);
  const html = join(root, 'index.html');
  return {
    name: 'vibe-engine',
    config: () => ({
      ...(own ? {} : { build: { rollupOptions: { input: html } } }),
      // A entrada é virtual: o Vite não acha Pixi/Babylon/Rapier antes de rodar e recarregaria a página no meio
      // (no multiplayer, isso derruba a conexão). Os pacotes da engine viram entradas do scan de dependências.
      optimizeDeps: { entries: [...engineEntries(root, config), 'src/**/*.ts'] },
    }),
    resolveId(id) {
      if (id === ENTRY) return RESOLVED;
      if (id === SERVER_ENTRY) return SERVER_RESOLVED;
      if (!own && id === html) return html;
      return null;
    },
    load(id) {
      if (id === RESOLVED) return entryCode(config, root, hooks.mode ?? 'dev');
      if (id === SERVER_RESOLVED) return serverEntryCode(config, root);
      if (!own && id === html) return htmlCode(config);
      return null;
    },
    configureServer(server) {
      if (own) return;
      // Sem index.html em disco: serve o gerado (passando pelas transformações do Vite).
      server.middlewares.use(async (req, res, next) => {
        const path = req.url?.split('?')[0];
        if (path !== '/' && path !== '/index.html') return next(); // com query (?debug, ?vibe-agent) também
        res.setHeader('content-type', 'text/html');
        res.end(await server.transformIndexHtml('/index.html', htmlCode(config)));
      });
    },
    // Mudou código do jogo: recarrega a página inteira (sessão nova, determinística) e avisa nos dois logs.
    handleHotUpdate({ file, server }) {
      // Jogo ou engine (pacotes linkados): qualquer código muda → página nova. HMR parcial deixaria módulos misturados.
      if (!/\.(ts|json)$/.test(file) || file.includes('/node_modules/.vite/')) return;
      const rel = relative(root, file);
      console.log(`[${new Date().toLocaleTimeString()}] vibe dev: ${rel} changed → session restarted`);
      hooks.onCodeChange?.(rel);
      // A entrada gerada carrega a versão do código (hash de src/): sem invalidar, o browser ficaria com a versão velha e o servidor novo recusaria (version-mismatch).
      const entry = server.moduleGraph.getModuleById(RESOLVED);
      if (entry) server.moduleGraph.invalidateModule(entry);
      server.ws.send({ type: 'custom', event: 'vibe:reload', data: { file: rel } });
      server.ws.send({ type: 'full-reload' });
      return [];
    },
  };
}

/** Arquivos de entrada dos pacotes que a entrada gerada importa (para o scan de dependências do Vite). */
function engineEntries(root: string, config: VibeConfig): string[] {
  const require = createRequire(join(root, 'vibe.config.ts'));
  const pkgs = ['@vibe-engine/core', '@vibe-engine/web', ...(config.dimension === '3d' ? ['@vibe-engine/3d', '@vibe-engine/renderer-3d'] : ['@vibe-engine/2d', '@vibe-engine/renderer-2d']), ...(config.net ? ['@vibe-engine/net'] : []), ...(config.net?.transport === 'p2p' ? ['@vibe-engine/p2p'] : [])];
  return pkgs.flatMap((p) => { try { return [realpathSync(require.resolve(p))]; } catch { return []; } });
}

function listTs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name.startsWith('.') || e.name === 'node_modules' ? [] : e.isDirectory() ? listTs(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
}

/**
 * Servidor de produção em um arquivo (`vibe build` com `net`): engine, jogo, física e `ws` embutidos.
 * Serve o cliente estático (pasta `client` ao lado) e o WebSocket na mesma porta. PORT e HOST por variável de ambiente.
 */
export function serverEntryCode(config: VibeConfig, root: string): string {
  const three = config.dimension === '3d';
  const input = config.input ? `/${relative(root, join(root, config.input)).replace(/\\/g, '/')}` : null;
  const physics = config.physics === false ? 'null' : three
    ? `(() => { const g = config.physics?.gravity; return createPhysics3D(g ? { gravity: { x: g[0], y: g[1], z: g[2] ?? 0 } } : {}); })`
    : `(() => { const g = config.physics?.gravity; return createPhysics2D({ ...(g ? { gravity: { x: g[0], y: g[1] } } : {}), ...(config.physics?.pixelsPerMeter ? { pixelsPerMeter: config.physics.pixelsPerMeter } : {}) }); })`;
  const version = JSON.stringify(projectVersion(root));
  return `// Gerado pelo vibe build (servidor de produção). Não editar.
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import config from '/vibe.config.ts';
import { World, netSettings } from '@vibe-engine/core';
import { defineRoom } from '@vibe-engine/net';
import { startRoomServer } from '@vibe-engine/net/node';
${config.physics === false ? '' : three ? "import { createPhysics3D } from '@vibe-engine/3d';" : "import { createPhysics2D } from '@vibe-engine/2d';"}
${input ? `import input from '${input}';` : 'const input = undefined;'}
const scenes = Object.fromEntries(Object.entries(import.meta.glob('/src/**/*.scene.ts', { eager: true, import: 'default' })).map(([f, d]) => [f.split('/').pop().slice(0, -'.scene.ts'.length), d]));
const found = Object.values(import.meta.glob('/src/**/*.room.ts', { eager: true, import: 'default' }));
const rooms = found.length ? found : [defineRoom('default', { scene: config.startScene ?? Object.keys(scenes)[0], maxPlayers: config.net?.maxPlayers ?? 8 })];
const physics = ${physics};
const arg = (name) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : undefined; };
const port = Number(process.env.PORT ?? arg('port') ?? config.net?.port ?? 8787);
const host = process.env.HOST ?? arg('host') ?? '0.0.0.0';
const server = await startRoomServer({
  rooms, port, host, version: ${version}, tickRate: config.tickRate ?? 60, ...netSettings(config).server,
  staticDir: join(dirname(fileURLToPath(import.meta.url)), '..', 'client'),
  createWorld: async (def, params) => {
    const world = new World({ seed: 1, tickRate: config.tickRate ?? 60, scenes, ...(input ? { input } : {}) });
    if (physics) world.setPhysics(await physics());
    await world.start(def.scene, params);
    return world;
  },
  onError: (err) => { console.error(err); process.exit(1); }, // world envenenado: o supervisor (Docker, systemd) reinicia
});
console.log(JSON.stringify({ msg: 'vibe server listening', port: server.port, host, rooms: server.hub.rooms().map((r) => r.id), version: ${version} }));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { void server.close().then(() => process.exit(0)); });
`;
}
