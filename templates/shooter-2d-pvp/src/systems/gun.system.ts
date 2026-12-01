import { defineSystem, type EntityRef } from '@vibe-engine/core';
import { Grounded, RigidBody2D, Sprite, Transform2D, overlap, raycast } from '@vibe-engine/2d';
import { NetOwner } from '@vibe-engine/net';
import { Fighter } from '../components/fighter.component.ts';
import { Arena, Bullet, Gun, Tracer } from '../components/gun.component.ts';
import { BulletImpact, KnifeSwung, RifleFired, ShotFired, WeaponSwapped } from '../events/combat.events.ts';
import { hurt } from '../rules/damage.ts';

const NEXT_WEAPON = { pistol: 'rifle', rifle: 'pistol' } as const;
const KNIFE = { radius: 20, angle: 1.1, damage: 2, cooldown: 24 };
/** Só lutadores vivos são alvo (morto fica escondido fora do mapa). */
const alive = (e: EntityRef) => e.has(Fighter) && e.read(Fighter).respawn === 0;

/**
 * Mira, troca de arma, tiro e faca de cada jogador. Ids das balas e dos traços são
 * `<tipo>-<player>-<n>`: o que o cliente prevê é o mesmo que o servidor cria.
 * Rifle e faca passam `by: gun.owner`: no multiplayer, vale o que esse jogador viu
 * na tela dele (lag compensation da engine), dentro dos limites do servidor.
 */
export const GunControl = defineSystem('gun.control', {
  after: ['fighter.controller'],
  query: [Gun, Transform2D, Sprite],
  update({ entities, world, inputOf, emit }) {
    const playing = world.entity('arena').read(Arena).status === 'playing';
    for (const g of entities) {
      const gun = g.write(Gun);
      const fighterId = `fighter-${gun.owner}`;
      if (!world.exists(fighterId)) continue;
      const owner = world.entity(fighterId);
      const f = owner.read(Fighter);
      const input = inputOf(gun.owner);
      g.write(Sprite).alpha = f.respawn > 0 ? 0 : 1;
      const [ax, ay] = input.vector('aim');
      const len = Math.hypot(ax, ay);
      if (len > 0) gun.aim = { x: ax / len, y: ay / len };
      const dir = gun.aim;
      const p = owner.read(Transform2D);
      owner.write(Sprite).flipX = dir.x < 0;
      if (input.pressed('swap')) {
        gun.weapon = NEXT_WEAPON[gun.weapon];
        gun.cooldown = 10;
        emit(WeaponSwapped, { gun: g.id, weapon: gun.weapon });
      }
      const t = g.write(Transform2D);
      gun.kick *= 0.6;
      if (gun.kick < 0.1) gun.kick = 0;
      t.x = p.x + dir.x * (4 - gun.kick);
      t.y = p.y + 5 + dir.y * (4 - gun.kick);
      t.rotation = Math.atan2(dir.y, dir.x);
      t.scaleX = gun.weapon === 'rifle' ? 1.6 : 1; // shortcut: o rifle é a pistola esticada até ter arte própria
      t.scaleY = dir.x < 0 ? -1 : 1;
      if (gun.cooldown > 0) gun.cooldown--;
      if (gun.knifeCooldown > 0) gun.knifeCooldown--;
      if (f.respawn > 0 || !playing) continue;

      // Faca: arco curto na frente, na direção da mira.
      if (input.pressed('knife') && gun.knifeCooldown === 0) {
        gun.knifeCooldown = KNIFE.cooldown;
        const at = { x: p.x, y: p.y + 3 };
        const hits = overlap(world, { at, radius: KNIFE.radius, dir, angle: KNIFE.angle, by: gun.owner, ignore: [fighterId], filter: alive });
        let landed = 0;
        for (const h of hits) if (hurt(world, world.entity(h.entity), gun.owner, KNIFE.damage, dir.x, emit)) landed++;
        emit(KnifeSwung, { fighter: fighterId, x: at.x + dir.x * 12, y: at.y + dir.y * 12, dir: { x: dir.x, y: dir.y }, hits: landed });
      }

      if (!input.down('fire') || gun.cooldown > 0) continue;
      gun.shots++;
      const body = owner.write(RigidBody2D);
      const muzzle = { x: t.x + dir.x * 10, y: t.y + dir.y * 10 };

      if (gun.weapon === 'rifle') {
        gun.cooldown = gun.rifleRate;
        gun.kick = 5;
        body.velocity.x -= dir.x * gun.recoil * 2;
        // Do centro do lutador (encostado na parede não atira através dela).
        const from = { x: p.x, y: t.y };
        const hit = raycast(world, { from, dir, range: gun.rifleRange, by: gun.owner, ignore: [fighterId], filter: (e) => !e.has(Fighter) || alive(e) });
        const to = hit ? hit.point : { x: from.x + dir.x * gun.rifleRange, y: from.y + dir.y * gun.rifleRange };
        if (hit && world.entity(hit.entity).has(Fighter)) hurt(world, world.entity(hit.entity), gun.owner, gun.rifleDamage, dir.x, emit);
        const length = Math.hypot(to.x - muzzle.x, to.y - muzzle.y);
        world.spawn(`tracer-${gun.owner}-${gun.shots}`, [
          Transform2D({ x: muzzle.x, y: muzzle.y, rotation: t.rotation }),
          Sprite({ width: length, height: 1, color: '#fff6c8', anchor: { x: 0, y: 0.5 }, layer: 5 }),
          Tracer(),
          NetOwner({ player: gun.owner }),
        ]);
        emit(RifleFired, { gun: g.id, from: muzzle, to, hit: hit?.entity ?? '' });
        continue;
      }

      gun.cooldown = gun.rate;
      gun.kick = 3;
      body.velocity.x -= dir.x * gun.recoil;
      if (!owner.has(Grounded)) body.velocity.y -= dir.y * gun.recoil * 0.6;
      const id = `bullet-${gun.owner}-${gun.shots}`;
      world.spawn(id, [
        Transform2D(muzzle),
        Sprite({ asset: 'sprites/bullet', layer: 4 }),
        Bullet({ owner: gun.owner, velocity: { x: dir.x * gun.bulletSpeed, y: dir.y * gun.bulletSpeed } }),
        NetOwner({ player: gun.owner, view: 'present' }), // nos outros clientes: no presente deles, saindo do cano que veem
      ]);
      emit(ShotFired, { gun: g.id, bullet: id, dir: { x: dir.x, y: dir.y } });
    }
  },
});

/**
 * Balas: a cada tick varrem o trecho que vão andar com `raycast`. Parede para a bala; lutador vivo
 * (que não é o dono) leva o dano. No multiplayer a bala é julgada no presente, sem `by`: ela é lenta,
 * dá para desviar, e quem leva o tiro vê a bala chegando (`NetOwner` com `view: 'present'`).
 * Quem atira em alvo correndo mira um pouco à frente. Para favorecer quem atira, passe
 * `by: b.owner, key: e.id` (o acerto vale contra onde o atirador via o alvo), ao custo de
 * quem leva tomar às vezes de uma bala que ainda parecia longe.
 */
export const BulletFlight = defineSystem('gun.bullets', {
  after: ['gun.control'],
  query: [Bullet, Transform2D],
  update({ entities, world, emit, time }) {
    for (const e of entities) {
      const b = e.write(Bullet);
      if (--b.ttl <= 0) { world.despawn(e.id); continue; }
      const t = e.write(Transform2D);
      const step = Math.hypot(b.velocity.x, b.velocity.y) * time.dt;
      const hit = raycast(world, { from: { x: t.x, y: t.y }, dir: b.velocity, range: step, ignore: [`fighter-${b.owner}`], filter: (x) => !x.has(Fighter) || alive(x) });
      if (!hit) { t.x += b.velocity.x * time.dt; t.y += b.velocity.y * time.dt; continue; }
      world.despawn(e.id);
      if (world.entity(hit.entity).has(Fighter)) hurt(world, world.entity(hit.entity), b.owner, b.damage, b.velocity.x, emit);
      else emit(BulletImpact, { x: hit.point.x, y: hit.point.y });
    }
  },
});

/** O traço do rifle esmaece e some. */
export const TracerFade = defineSystem('gun.tracer-fade', {
  query: [Tracer, Sprite],
  update({ entities, world }) {
    for (const e of entities) {
      const ttl = --e.write(Tracer).ttl;
      if (ttl <= 0) world.despawn(e.id);
      else e.write(Sprite).alpha = ttl / 8;
    }
  },
});
