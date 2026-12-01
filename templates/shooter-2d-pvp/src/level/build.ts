/** Monta a arena a partir do mapa: chão e plataformas viram um Tilemap; câmera e HUD são locais de cada jogador. */
import type { GridMap, SceneSetupContext } from '@vibe-engine/core';
import type { RoomParams } from '@vibe-engine/net';
import ArenaRoom from '../rooms/arena.room.ts';
import { Camera2D, Tilemap, Transform2D, autotile, cellCenter, edges, standingY, tilemapFromGrid } from '@vibe-engine/2d';
import { Arena, Connection } from '../components/gun.component.ts';
import { hud, waiting } from '../ui/hud.ui.ts';

export const TILE = 18;
export const FIGHTER_HEIGHT = 24;

/** Pontos de nascimento, em ordem de leitura do mapa. O jogador pN nasce no ponto (N-1) % total. */
export function spawnPoints(map: GridMap): Array<{ x: number; y: number }> {
  return map.cells('spawn').map((c) => ({ x: cellCenter(c, TILE).x, y: standingY(c, TILE, FIGHTER_HEIGHT) }));
}

export function buildArena({ spawn, params }: SceneSetupContext, map: GridMap): void {
  // Regras da sala (sem sala, como em `vibe run` e nos testes: os defaults).
  const room = params as RoomParams<ReturnType<typeof ArenaRoom.resolveRules>> | undefined;
  const rules = room?.rules ?? ArenaRoom.resolveRules();
  spawn('arena-map', [Transform2D({ x: 0, y: 0 }), Tilemap(tilemapFromGrid(map, {
    tileset: 'sprites/tiles',
    tileWidth: TILE,
    layers: {
      ground: {
        match: 'ground', collides: true,
        tiles: autotile({
          alone: { single: 0, left: 1, mid: 2, right: 3 },
          top: { single: 20, left: 21, mid: 22, right: 23 },
          middle: { single: 120, left: 121, mid: 122, right: 123 },
          bottom: { single: 140, left: 141, mid: 142, right: 143 },
        }),
      },
      planks: { match: 'plank', collides: true, tiles: edges({ single: 47, left: 48, mid: 49, right: 50 }) },
      // Borda e fundo.
      bedrock: { match: 'bedrock', collides: true, tiles: 29 },
    },
  }))]);
  const size = { width: map.width * TILE, height: map.height * TILE };
  spawn('arena', [Arena({ ...size, room: room?.room.name ?? '', killLimit: rules.killLimit, respawnTicks: Math.round(rules.respawnSeconds * 60), gravityScale: rules.lowGravity ? 0.5 : 1 })]);
  // Local (net: 'local'): cada cliente tem a sua; o system camera.follow-local aponta para o próprio lutador.
  spawn('camera', [Camera2D({ zoom: 2, deadzone: { x: 16, y: 24 }, smoothing: 0.12, lookahead: { x: 24, y: 0 }, bounds: { x: 0, y: 0, ...size } })]);
  spawn('connection', [Connection()]);
  spawn('hud', hud());
  spawn('waiting', waiting());
}
