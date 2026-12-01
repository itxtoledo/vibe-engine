/** `vibe serve`: servidor de jogo multiplayer (Node, WebSocket) para projetos com `net` no config. */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { netSettings } from '@vibe-engine/core';
import { CliError, defineCommand } from './registry.ts';
import { CONFIG_FILE, PROJECT_ERRORS, createWorld, loadProject, projectVersion } from './project.ts';
import { DEFAULT_NET_PORT } from './vite-plugin.ts';


export const serve = defineCommand<{ url: string; port: number; rooms: string[]; version: string }>({
  name: 'serve',
  summary: 'Run the multiplayer game server (authoritative, WebSocket) for a project with net in vibe.config.ts',
  flags: {
    port: { type: 'number', doc: `port (default: net.port or ${DEFAULT_NET_PORT})` },
    host: { type: 'string', default: '127.0.0.1', doc: "interface ('0.0.0.0' to accept other machines)" },
  },
  output: { url: 'ws:// address', port: 'port', rooms: 'rooms open at start (type-n)', version: 'game version; clients built from other code are refused' },
  errors: { ...PROJECT_ERRORS, 'net-not-configured': 'vibe.config.ts has no net, or @vibe-engine/net is not installed', 'port-in-use': 'the port is taken' },
  async run({ flags, io }) {
    const project = await loadProject(io.cwd);
    const net = project.config.net;
    if (!net) throw new CliError('net-not-configured', 'this project is single-player (no net in vibe.config.ts)', { source: CONFIG_FILE, hint: 'add net: {} to vibe.config.ts' });
    if (net.transport === 'p2p') throw new CliError('net-not-configured', "net.transport is 'p2p': there is no server to run (the host's browser tab is the server)", { source: CONFIG_FILE, hint: 'vibe dev / vibe build serve the static game; players create or join a room in the page' });
    let entry: string;
    try { entry = createRequire(join(io.cwd, CONFIG_FILE)).resolve('@vibe-engine/net/node'); } catch {
      throw new CliError('net-not-configured', '@vibe-engine/net is not installed in this project', { hint: 'add @vibe-engine/net to package.json' });
    }
    const mod = await import(pathToFileURL(entry).href);
    const netPkg = await import(pathToFileURL(createRequire(join(io.cwd, CONFIG_FILE)).resolve('@vibe-engine/net')).href);
    // Sem *.room.ts: uma sala só ('default'), na cena inicial, como antes.
    const scene = project.config.startScene ?? project.scenes[0]?.id;
    if (!scene && project.rooms.length === 0) throw new CliError('scene-not-found', 'the project has no scenes', { hint: 'add a src/<id>.scene.ts' });
    const rooms = project.rooms.length ? project.rooms.map((r) => r.def) : [netPkg.defineRoom('default', { scene, maxPlayers: net.maxPlayers ?? 8 })];
    const port = (flags.port as number | undefined) ?? net.port ?? DEFAULT_NET_PORT;
    const version = projectVersion(io.cwd);
    let server: { hub: { rooms(): Array<{ id: string }> } };
    try {
      server = await mod.startRoomServer({
        rooms, port, host: flags.host as string, version, tickRate: project.config.tickRate ?? 60,
        ...netSettings(project.config).server,
        createWorld: async (def: { scene: string }, params: unknown) => { const w = await createWorld(project, 1); await w.start(def.scene, params); return w; },
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'EADDRINUSE') throw new CliError('port-in-use', `port ${port} is in use`, { hint: `vibe serve --port ${port + 1}` });
      throw err;
    }
    return { url: `ws://${flags.host}:${port}`, port, rooms: server.hub.rooms().map((r) => r.id), version };
  },
  human: (o) => `vibe serve: ${o.url}  (rooms ${o.rooms.join(', ')}, version ${o.version})\nCtrl+C stops`,
});
