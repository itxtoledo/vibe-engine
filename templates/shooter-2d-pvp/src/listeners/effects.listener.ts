import { defineListener, type World } from '@vibe-engine/core';
import { CameraShake, ParticleBurst, shownPosition } from '@vibe-engine/2d';
import { BulletImpact, FighterHit, FighterJumped, FighterKilled, FighterLanded, FighterRespawned, KnifeSwung, RifleFired, ShotFired, WeaponSwapped } from '../events/combat.events.ts';

/** Onde o jogador vê a entidade (interpolada/suavizada): a faísca sai de onde está o desenho, não a simulação. */
const pos = (world: World, id: string) => shownPosition(world, id);
/** Tremor só para quem está envolvido: o seu tiro, você levando ou dando dano. */
const mine = (world: World, ...ids: string[]) => ids.some((id) => id === `fighter-${world.localPlayer}` || id === `gun-${world.localPlayer}` || id === world.localPlayer);

/** Som (posicional: `at`), partículas, tremor e hit-stop. As regras só emitem eventos; o feedback é decidido aqui. */
export const Effects = defineListener('arena.effects', (on) => {
  on(FighterJumped, (e, { world, audio, random, emit }) => {
    audio.play('audio/jump', { volume: 0.5, pitch: 0.95 + random.float() * 0.1, at: e.fighter });
    const p = pos(world, e.fighter);
    if (p) emit(ParticleBurst, { x: p.x, y: p.y + 12, preset: 'dust' });
  });
  on(FighterLanded, (e, { world, emit }) => {
    const p = pos(world, e.fighter);
    if (p) emit(ParticleBurst, { x: p.x, y: p.y + 12, preset: 'dust', config: { count: e.airTicks > 40 ? 12 : 6 } });
  });
  on(ShotFired, (e, { world, audio, random, emit }) => {
    audio.play('audio/shoot', { volume: 0.4, pitch: 0.9 + random.float() * 0.2, at: e.gun });
    const g = pos(world, e.gun);
    if (g) emit(ParticleBurst, { x: g.x + e.dir.x * 10, y: g.y + e.dir.y * 10, preset: 'sparks', config: { count: 4, angle: [-25, 25], speed: [60, 120], gravity: 0 }, angle: (Math.atan2(e.dir.y, e.dir.x) * 180) / Math.PI });
    if (mine(world, e.gun)) emit(CameraShake, { amount: 0.6, seconds: 0.06 });
  });
  on(RifleFired, (e, { world, audio, emit }) => {
    audio.play('audio/shoot', { volume: 0.55, pitch: 0.6, at: e.from });
    const deg = (Math.atan2(e.to.y - e.from.y, e.to.x - e.from.x) * 180) / Math.PI;
    emit(ParticleBurst, { x: e.from.x, y: e.from.y, preset: 'sparks', config: { count: 6, angle: [-15, 15], speed: [80, 160], gravity: 0 }, angle: deg });
    if (!e.hit.startsWith('fighter-')) emit(ParticleBurst, { x: e.to.x, y: e.to.y, preset: 'sparks', config: { count: 6 } });
    if (mine(world, e.gun)) emit(CameraShake, { amount: 1.5, seconds: 0.1 });
  });
  on(KnifeSwung, (e, { audio, emit }) => {
    audio.play('audio/jump', { volume: 0.35, pitch: 1.8, at: { x: e.x, y: e.y } }); // shortcut: assobio do golpe com o som do pulo até ter um som próprio
    emit(ParticleBurst, { x: e.x, y: e.y, preset: 'dust', config: { count: 5, angle: [-40, 40], speed: [40, 90], gravity: 0 }, angle: (Math.atan2(e.dir.y, e.dir.x) * 180) / Math.PI });
  });
  on(WeaponSwapped, (e, { audio }) => audio.play('audio/jump', { volume: 0.25, pitch: 0.7, at: e.gun }));
  on(FighterHit, (e, { world, audio, emit, hitStop }) => {
    audio.play('audio/enemy-hit', { volume: 0.6, at: e.fighter });
    const p = pos(world, e.fighter);
    if (p) emit(ParticleBurst, { x: p.x, y: p.y + 4, preset: 'sparks' });
    if (mine(world, e.fighter, e.by)) { emit(CameraShake, { amount: 2, seconds: 0.12 }); hitStop(2); }
  });
  on(FighterKilled, (e, { world, audio, emit }) => {
    audio.play('audio/enemy-defeat', { volume: 0.8, at: { x: e.x, y: e.y } });
    emit(ParticleBurst, { x: e.x, y: e.y + 4, preset: 'explosion' });
    if (mine(world, e.fighter, e.by)) emit(CameraShake, { amount: 3.5, seconds: 0.3 });
  });
  on(FighterRespawned, (e, { world, emit }) => { const p = pos(world, e.fighter); if (p) emit(ParticleBurst, { x: p.x, y: p.y, preset: 'smoke' }); });
  on(BulletImpact, (e, { emit }) => emit(ParticleBurst, { x: e.x, y: e.y, preset: 'sparks', config: { count: 6 } }));
});
