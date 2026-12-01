import { defineSystem } from '@vibe-engine/core';
import { RigidBody2D, Sprite, Transform2D } from '@vibe-engine/2d';
import { Fighter } from '../components/fighter.component.ts';
import { Arena } from '../components/gun.component.ts';
import { FighterRespawned, MatchOver } from '../events/combat.events.ts';
import { kill } from '../rules/damage.ts';

const SPAWN_SHIELD = 90;

/** Cair do mapa mata (crédito para quem acertou por último); morto renasce depois de 2 s com escudo. */
export const Respawn = defineSystem('fighter.respawn', {
  stage: 'postPhysics',
  query: [Fighter, Transform2D, RigidBody2D, Sprite],
  update({ entities, world, emit }) {
    const arena = world.entity('arena').read(Arena);
    for (const e of entities) {
      const f = e.write(Fighter);
      if (f.respawn === 0 && e.read(Transform2D).y > arena.height + 48) kill(world, e, f.lastHitBy, emit);
      if (f.respawn > 0) {
        if (--f.respawn > 0) continue;
        const t = e.write(Transform2D);
        t.x = f.spawn.x;
        t.y = f.spawn.y;
        e.write(RigidBody2D).gravityScale = arena.gravityScale;
        f.hp = f.maxHp;
        f.lastHitBy = '';
        f.invulnerable = SPAWN_SHIELD;
        emit(FighterRespawned, { fighter: e.id });
      }
      if (f.invulnerable > 0) f.invulnerable--;
      e.write(Sprite).alpha = f.respawn > 0 ? 0 : f.invulnerable > 0 && Math.floor(f.invulnerable / 5) % 2 === 0 ? 0.4 : 1;
    }
  },
});

/** Fim de partida: alguém chegou ao limite de abates → mostra o vencedor por 4 s e começa outra (placar zerado, todos renascem). */
export const MatchRules = defineSystem('match.rules', {
  stage: 'postPhysics',
  after: ['fighter.respawn'],
  update({ world, emit }) {
    const arena = world.entity('arena').write(Arena);
    const fighters = world.query(Fighter);
    if (arena.status === 'playing') {
      const best = fighters.find((e) => e.read(Fighter).kills >= arena.killLimit);
      if (best) { arena.status = 'over'; arena.winner = best.read(Fighter).owner; arena.resetIn = 240; emit(MatchOver, { winner: arena.winner }); }
      return;
    }
    if (--arena.resetIn > 0) return;
    arena.status = 'playing';
    arena.winner = '';
    for (const e of fighters) {
      const f = e.write(Fighter);
      f.kills = 0;
      f.deaths = 0;
      f.respawn = 1; // renasce no próximo tick, no ponto de nascimento
    }
  },
});
