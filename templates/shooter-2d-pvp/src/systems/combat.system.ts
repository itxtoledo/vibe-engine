import { defineSystem } from '@vibe-engine/core';
import { RigidBody2D, Sprite, Tilemap, Transform2D, TriggerEnter, pairWith } from '@vibe-engine/2d';
import { Fighter } from '../components/fighter.component.ts';
import { Arena, Bullet } from '../components/gun.component.ts';
import { BulletImpact, FighterRespawned, MatchOver } from '../events/combat.events.ts';
import { hurt, kill } from '../rules/damage.ts';

const SPAWN_SHIELD = 90;

/** Bala × lutador (dano, knockback, morte, placar), bala × cenário. Autoritativo no servidor; o cliente prevê e é corrigido. */
export const Combat = defineSystem('combat.hits', {
  stage: 'postPhysics',
  reads: [TriggerEnter],
  update({ world, events, emit }) {
    for (const hit of events.read(TriggerEnter)) {
      const shot = pairWith(world, hit, Bullet);
      if (!shot) continue;
      const [bullet, target] = shot;
      if (!world.exists(bullet.id) || !world.exists(target.id)) continue;
      const b = bullet.read(Bullet);
      if (target.has(Tilemap)) {
        const at = bullet.read(Transform2D);
        emit(BulletImpact, { x: at.x, y: at.y });
        world.despawn(bullet.id);
        continue;
      }
      if (!target.has(Fighter)) continue;
      const f = target.read(Fighter);
      if (f.owner === b.owner || f.respawn > 0) continue; // a própria bala e quem já morreu
      hurt(world, target, b.owner, b.damage, bullet.read(RigidBody2D).velocity.x, emit);
      world.despawn(bullet.id);
    }
  },
});

/** Cair do mapa mata (crédito para quem acertou por último); morto renasce depois de 2 s com escudo. */
export const Respawn = defineSystem('fighter.respawn', {
  stage: 'postPhysics',
  after: ['combat.hits'],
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
