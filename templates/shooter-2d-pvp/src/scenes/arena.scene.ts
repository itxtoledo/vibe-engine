import { defineScene } from '@vibe-engine/core';
import map from '../maps/arena.map.ts';
import { buildArena } from '../level/build.ts';
import { FighterController } from '../systems/fighter-controller.system.ts';
import { BulletLifetime, GunControl, TracerFade } from '../systems/gun.system.ts';
import { Combat, MatchRules, Respawn } from '../systems/combat.system.ts';
import { ConnectionStatus, LocalView } from '../systems/view.system.ts';
import { Players } from '../listeners/players.listener.ts';
import { Effects } from '../listeners/effects.listener.ts';

export default defineScene({
  systems: [FighterController, GunControl, BulletLifetime, TracerFade, Combat, Respawn, MatchRules, LocalView],
  listeners: [Players, Effects, ConnectionStatus],
  setup: (ctx) => buildArena(ctx, map),
});
