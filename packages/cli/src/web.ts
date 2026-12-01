/** `vibe dev` (preview no browser) e `vibe build` (site estático), os dois pelo Vite com o plugin da engine. */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, resolve } from 'node:path';
import { CliError, defineCommand } from './registry.ts';
import { PROJECT_ERRORS, loadProject } from './project.ts';
import { DEFAULT_NET_PORT, SERVER_ENTRY, hasOwnHtml, vibePlugin } from './vite-plugin.ts';

export const dev = defineCommand<{ url: string; dimension: string; scene: string; entry: string; server: string | null }>({
  name: 'dev',
  summary: 'Open the game in the browser (localhost) with the discovered scenes; a code change restarts the session and says so in the log',
  flags: {
    port: { type: 'number', default: 5173, doc: 'port (fails if taken)' },
    host: { type: 'boolean', default: false, doc: 'listen on the network too (to open on a phone)' },
  },
  output: { url: 'where the game is', dimension: '2d or 3d', scene: 'first scene', entry: "'generated' (no index.html) or 'index.html'", server: 'multiplayer: ws:// of the game server (restarted on every code change), or null' },
  errors: { ...PROJECT_ERRORS, 'port-in-use': 'the port is taken (another vibe dev?)' },
  async run({ flags, io }) {
    const project = await loadProject(io.cwd); // mesmos erros do vibe run antes de subir o servidor
    const { createServer } = await import('vite');
    // O servidor do jogo só sobe depois da página: se a porta da página estiver ocupada, nada fica órfão.
    let game: ReturnType<typeof gameServer> | null = null;
    const server = await createServer({ root: io.cwd, configFile: false, plugins: [vibePlugin(io.cwd, project.config, project.config.net && project.config.net.transport !== 'p2p' ? { onCodeChange: () => { void game?.restart(); } } : {})], server: { port: flags.port as number, strictPort: true, host: flags.host as boolean }, logLevel: 'warn' });
    try {
      await server.listen();
    } catch (err) {
      await server.close();
      if ((err as { code?: string }).code === 'EADDRINUSE' || /in use/i.test((err as Error).message)) throw new CliError('port-in-use', `port ${flags.port} is in use`, { hint: `vibe dev --port ${(flags.port as number) + 1}` });
      throw err;
    }
    if (project.config.net && project.config.net.transport !== 'p2p') game = gameServer(io.cwd, project.config.net.port ?? DEFAULT_NET_PORT);
    const url = server.resolvedUrls?.local[0] ?? `http://localhost:${flags.port}/`;
    return { url, dimension: project.config.dimension, scene: project.config.startScene ?? project.scenes[0]?.id ?? '', entry: hasOwnHtml(io.cwd) ? 'index.html' : 'generated', server: game ? `ws://127.0.0.1:${game.port}` : null };
  },
  human: (o) => `vibe dev: ${o.url}  (${o.dimension}, scene ${o.scene}${o.entry === 'index.html' ? ', using index.html' : ''})${o.server ? `\ngame server: ${o.server} (open the URL in two tabs to play against yourself)` : ''}\nediting src/ restarts the session; Ctrl+C stops`,
});

interface BuiltFile { file: string; bytes: number }

export const build = defineCommand<{ outDir: string; files: BuiltFile[]; bytes: number; server: string | null }>({
  name: 'build',
  summary: 'Build the game as a static site (index.html + JS + assets); multiplayer projects also get a one-file server (dist/server/server.mjs) and a Dockerfile',
  flags: {
    target: { type: 'string', default: 'web', doc: "only 'web' for now" },
    out: { type: 'string', default: 'dist', doc: 'output folder (emptied first)' },
  },
  output: { outDir: 'output folder', files: 'each file with bytes', bytes: 'total', server: 'multiplayer: path of the server bundle (node server.mjs; serves the client and the WebSocket on one port), or null' },
  errors: { ...PROJECT_ERRORS, 'build-failed': 'the bundler failed (message and source in the error)' },
  async run({ flags, io }) {
    if (flags.target !== 'web') throw new CliError('usage', `unknown target '${flags.target}'`, { expected: 'web' });
    const project = await loadProject(io.cwd);
    const outDir = resolve(io.cwd, flags.out as string);
    const { build: viteBuild } = await import('vite');
    const net = !!project.config.net && project.config.net.transport !== 'p2p'; // p2p: sem servidor, só o site estático
    const clientDir = net ? join(outDir, 'client') : outDir;
    try {
      if (net) (await import('node:fs')).rmSync(outDir, { recursive: true, force: true });
      await viteBuild({ root: io.cwd, configFile: false, base: './', logLevel: 'warn', plugins: [vibePlugin(io.cwd, project.config, { mode: 'build' })], build: { outDir: clientDir, emptyOutDir: true, target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 8192 } });
      if (net) {
        // Servidor em um arquivo: engine, jogo, física (wasm embutido) e ws. Sem node_modules na máquina de produção.
        await viteBuild({
          root: io.cwd, configFile: false, logLevel: 'warn', plugins: [vibePlugin(io.cwd, project.config, { mode: 'build' })],
          ssr: { noExternal: true, target: 'node' },
          build: { ssr: SERVER_ENTRY, outDir: join(outDir, 'server'), emptyOutDir: true, target: 'node24', minify: false, rollupOptions: { external: ['bufferutil', 'utf-8-validate', /^node-datachannel(\/.*)?$/], output: { entryFileNames: 'server.mjs', format: 'es' } } },
        });
        writeFileSync(join(outDir, 'Dockerfile'), dockerfile(project.config.net?.transport === 'webrtc' ? { datachannel: datachannelVersion(io.cwd), ports: project.config.net.rtc?.ports } : null));
        writeFileSync(join(outDir, 'DEPLOY.md'), deployGuide(project.config.name ?? 'game', project.config.net?.port ?? DEFAULT_NET_PORT));
      }
    } catch (err) {
      const e = err as Error & { id?: string };
      throw new CliError('build-failed', e.message.split('\n')[0]!, { ...(e.id ? { source: relative(io.cwd, e.id) } : {}) });
    }
    const files = list(outDir).map((f) => ({ file: relative(outDir, f), bytes: statSync(f).size }));
    return { outDir: relative(io.cwd, outDir) || '.', files, bytes: files.reduce((n, f) => n + f.bytes, 0), server: net ? relative(io.cwd, join(outDir, 'server', 'server.mjs')) : null };
  },
  human: (o) => `${o.files.map((f) => `  ${f.file.padEnd(48)} ${(f.bytes / 1024).toFixed(1).padStart(8)} kB`).join('\n')}\nbuilt ${o.files.length} files, ${(o.bytes / 1024 / 1024).toFixed(2)} MB → ${o.outDir}/${o.server ? `\nmultiplayer: node ${o.server} serves the game and the WebSocket on one port (PORT, HOST); see ${o.outDir}/DEPLOY.md` : ' (open with any static server)'}`,
});

function list(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((e) => (e.isDirectory() ? list(join(dir, e.name)) : [join(dir, e.name)]));
}

/**
 * Servidor do jogo como processo filho (`vibe serve`): reiniciar é a única forma de o Node pegar o código novo.
 * Reinícios entram numa fila e mudanças juntas (vários arquivos no mesmo instante) viram um só: dois
 * reinícios ao mesmo tempo deixavam um servidor velho órfão segurando a porta.
 */
export function gameServer(root: string, port: number, opts: { log?: (line: string) => void; debounceMs?: number } = {}) {
  const bin = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './bin.ts' : './bin.js', import.meta.url)); // src no repo, dist no npm
  const log = opts.log ?? ((l: string) => console.log(l));
  const children = new Set<ChildProcess>();
  let current: ChildProcess | null = null;
  const prefix = (chunk: Buffer) => String(chunk).trimEnd().split('\n').map((l) => `[server] ${l}`).join('\n');
  const start = () => {
    const c = spawn(process.execPath, [bin, 'serve', '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(c);
    c.stdout!.on('data', (d: Buffer) => log(prefix(d)));
    c.stderr!.on('data', (d: Buffer) => log(prefix(d)));
    c.on('exit', (code) => { children.delete(c); if (current === c && code) log(`[server] stopped (exit ${code}); fix the error and save to restart`); });
    current = c;
  };
  /** Para todos os filhos (inclusive algum que ainda esteja subindo) e espera a porta ficar livre. */
  const stopAll = () => Promise.all([...children].map((c) => new Promise<void>((resolve) => {
    if (c.exitCode !== null || c.signalCode !== null) return resolve();
    c.once('exit', () => resolve());
    c.kill();
  })));
  let queue = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const waiting: Array<() => void> = [];
  const kill = () => { for (const c of children) c.kill(); };
  process.once('exit', kill);
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => { kill(); process.exit(0); });
  start();
  return {
    port,
    restart(): Promise<void> {
      return new Promise((resolve) => {
        waiting.push(resolve); // pedidos juntos pelo intervalo esperam o mesmo reinício
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          const done = waiting.splice(0);
          queue = queue.then(async () => { current = null; await stopAll(); start(); }).then(() => { for (const r of done) r(); });
        }, opts.debounceMs ?? 120);
      });
    },
    async close() { if (timer) clearTimeout(timer); await queue; current = null; await stopAll(); },
    get running() { return [...children].filter((c) => c.exitCode === null).length; },
  };
}

/** Dockerfile do build. Com WebRTC: instala o node-datachannel (nativo, não entra no bundle) e expõe as portas UDP. */
export function dockerfile(rtc: { datachannel: string; ports?: [number, number] | undefined } | null): string {
  const udp = rtc?.ports ? (rtc.ports[0] === rtc.ports[1] ? `${rtc.ports[0]}/udp` : `${rtc.ports[0]}-${rtc.ports[1]}/udp`) : '';
  return `# Gerado pelo vibe build. Uma imagem: o servidor do jogo serve a página e o WebSocket na mesma porta.
FROM node:24-slim
WORKDIR /app
${rtc ? `# WebRTC (net.transport 'webrtc'): biblioteca nativa, instalada aqui (binário pronto, sem compilar).
RUN npm install --omit=dev --no-save node-datachannel@${rtc.datachannel}
` : ''}COPY client ./client
COPY server ./server
ENV PORT=8080 HOST=0.0.0.0 NODE_ENV=production
EXPOSE 8080${udp ? ` ${udp}` : ''}
USER node
CMD ["node", "server/server.mjs"]
`;
}

/** Versão do node-datachannel instalada no projeto (a mesma vai para a imagem). */
export function datachannelVersion(root: string): string {
  try {
    // O package.json não está nos `exports`: sobe da entrada do pacote até achá-lo.
    for (let dir = dirname(createRequire(join(root, 'package.json')).resolve('node-datachannel')); dir !== dirname(dir); dir = dirname(dir)) {
      const pkg = join(dir, 'package.json');
      if (existsSync(pkg)) { const p = JSON.parse(readFileSync(pkg, 'utf8')); if (p.name === 'node-datachannel') return p.version as string; }
    }
  } catch { /* não instalado */ }
  {
    throw new CliError('build-failed', "net.transport is 'webrtc' but node-datachannel is not installed in the project", { hint: 'pnpm add node-datachannel' });
  }
}

function deployGuide(name: string, devPort: number): string {
  return `# Deploy de ${name}

Este diretório é o jogo pronto para produção:

- \`client/\`: a página (HTML, JS, assets).
- \`server/server.mjs\`: o servidor do jogo em **um arquivo** (engine, jogo, física e WebSocket embutidos). Precisa só de Node 24, sem \`npm install\`.
- \`Dockerfile\`: a imagem com os dois.

O servidor serve a página e aceita o WebSocket em \`/ws\` **na mesma porta**. No browser, o jogo conecta sozinho em \`wss://<seu domínio>/ws\`. \`/health\` responde \`{ ok, rooms }\` para o provedor saber se está vivo.

## Rodar

\`\`\`sh
node server/server.mjs                 # porta ${devPort} (net.port), escuta em 0.0.0.0
PORT=8080 node server/server.mjs       # ou PORT/HOST por variável de ambiente
\`\`\`

## Docker (qualquer VPS ou provedor de containers)

\`\`\`sh
docker build -t ${name} .
docker run -p 8080:8080 --restart unless-stopped ${name}
\`\`\`

## HTTPS (wss)

Browsers exigem \`wss://\` em páginas \`https://\`. Coloque um proxy com TLS na frente da porta do jogo. Com Caddy (certificado automático):

\`\`\`
seu-dominio.com {
  reverse_proxy localhost:8080
}
\`\`\`

Fly.io, Railway, Render e Cloudflare Tunnel também servem: aponte para a porta do container. O WebSocket passa pelo mesmo endereço.

## Cliente em outro lugar (CDN)

Para hospedar \`client/\` separado do servidor, defina \`net.url\` no \`vibe.config.ts\` (ex.: \`'wss://jogo.seu-dominio.com/ws'\`) e rode \`vibe build\` de novo.

## Versão

Cliente e servidor do mesmo build têm a mesma versão. Depois de publicar uma versão nova, quem estiver com a página antiga é recusado com "recarregue a página".
`;
}
