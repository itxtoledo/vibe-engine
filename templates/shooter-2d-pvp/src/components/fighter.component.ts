import { defineComponent, t } from '@vibe-engine/core';

export const COLORS = ['green', 'blue', 'pink', 'yellow'] as const;

/** Um jogador na arena (`fighter-<player>`). Movimento com game feel + vida, morte e placar. */
export const Fighter = defineComponent('Fighter', {
  owner: t.string({ doc: 'id do jogador na rede (p1, p2...): de quem é o input' }),
  color: t.enum(COLORS, { default: 'green' }),
  name: t.string({ maxLength: 16, doc: 'do perfil ao entrar (sem nome: a cor)' }),
  // Movimento (mesmos valores do platformer-2d)
  speed: t.number({ default: 130, unit: 'px/s' }),
  accel: t.number({ default: 1600, unit: 'px/s²' }),
  airAccel: t.number({ default: 1000, unit: 'px/s²' }),
  jump: t.number({ default: 340, unit: 'px/s' }),
  jumpCut: t.number({ default: 0.45, min: 0, max: 1 }),
  fallGravity: t.number({ default: 500, unit: 'px/s²' }),
  maxFall: t.number({ default: 440, unit: 'px/s' }),
  coyoteTicks: t.int({ default: 6, min: 0 }),
  bufferTicks: t.int({ default: 6, min: 0 }),
  coyote: t.int({ min: 0 }),
  buffer: t.int({ min: 0 }),
  airTicks: t.int({ min: 0 }),
  // Combate
  maxHp: t.int({ default: 5, min: 1 }),
  hp: t.int({ default: 5, min: 0 }),
  invulnerable: t.int({ min: 0, doc: 'ticks sem levar dano (depois de nascer)' }),
  stun: t.int({ min: 0, doc: 'ticks sem controle depois do knockback' }),
  respawn: t.int({ min: 0, doc: '> 0: morto, renasce quando chegar a 0' }),
  lastHitBy: t.string({ doc: 'quem acertou por último (crédito se cair do mapa)' }),
  kills: t.int({ min: 0 }),
  deaths: t.int({ min: 0 }),
  spawn: t.vec2(),
});
