import { defineComponent, t } from '@vibe-engine/core';

/**
 * A arma de um lutador (`gun-<player>`). Segurar o tiro dispara a cada `rate` ticks.
 * `pistol` atira balas (simuladas no servidor); `rifle` é tiro instantâneo (raycast com
 * lag compensation: vale o que o atirador viu). A faca é de todo lutador (`knifeCooldown`).
 */
export const Gun = defineComponent('Gun', {
  owner: t.string({ doc: 'id do jogador' }),
  weapon: t.enum(['pistol', 'rifle'] as const, { default: 'pistol' }),
  rate: t.int({ default: 12, min: 1, doc: 'pistola' }),
  rifleRate: t.int({ default: 45, min: 1 }),
  rifleRange: t.number({ default: 420, unit: 'px' }),
  rifleDamage: t.int({ default: 2, min: 1 }),
  knifeCooldown: t.int({ min: 0 }),
  cooldown: t.int({ min: 0 }),
  bulletSpeed: t.number({ default: 340, unit: 'px/s' }),
  recoil: t.number({ default: 80, min: 0, unit: 'px/s' }),
  kick: t.number({ min: 0, unit: 'px' }),
  shots: t.int({ min: 0, doc: 'contador para ids estáveis das balas (bullet-<player>-<n>), iguais no cliente e no servidor' }),
  aim: t.vec2({ default: { x: 1, y: 0 } }),
});

/** Traço do tiro do rifle (só visual, some em poucos ticks). */
export const Tracer = defineComponent('Tracer', { ttl: t.int({ default: 8, min: 0 }) });

/**
 * Bala: anda em linha reta e, a cada tick, varre o caminho com `raycast` (`by` = dono, `key` = id da bala).
 * Assim o acerto é julgado contra o que o atirador via (lag compensation de projétil), não contra a física.
 */
export const Bullet = defineComponent('Bullet', {
  owner: t.string(),
  ttl: t.int({ default: 70, min: 0 }),
  damage: t.int({ default: 1, min: 1 }),
  velocity: t.vec2({ doc: 'px/s' }),
});

/** A partida (entidade `arena`): tamanho, regras da sala e estado. */
export const Arena = defineComponent('Arena', {
  width: t.number({ unit: 'px' }),
  height: t.number({ unit: 'px' }),
  room: t.string({ doc: 'nome da sala' }),
  killLimit: t.int({ default: 10, min: 1 }),
  respawnTicks: t.int({ default: 120, min: 1 }),
  gravityScale: t.number({ default: 1, min: 0 }),
  status: t.enum(['playing', 'over'] as const, { default: 'playing' }),
  winner: t.string(),
  resetIn: t.int({ min: 0, doc: 'ticks até a próxima partida (depois de alguém vencer)' }),
});

/** Estado da conexão deste cliente (entidade `connection`, só local: não vai para a rede). */
export const Connection = defineComponent('Connection', {
  status: t.enum(['connected', 'reconnecting', 'lost'] as const, { default: 'connected' }),
}, { net: 'local' });
