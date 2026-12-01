import { t } from '@vibe-engine/core';
import { defineRoom } from '@vibe-engine/net';

/**
 * A sala da arena: até 4 jogadores. As regras são escolhidas ao criar a sala (o lobby
 * mostra e oferece presets) e chegam à cena em `params.rules`, iguais no servidor e no cliente.
 * O perfil (nome digitado no lobby) chega validado em `NetPlayerJoined`.
 */
export default defineRoom('arena', {
  scene: 'arena',
  maxPlayers: 4,
  open: 1, // uma sala sempre aberta para entrar rápido
  name: 'Arena',
  rules: {
    killLimit: t.int({ default: 10, min: 1, max: 50, doc: 'abates para vencer a partida' }),
    respawnSeconds: t.number({ default: 2, min: 0.5, max: 10, unit: 's' }),
    lowGravity: t.boolean({ doc: 'metade da gravidade: pulos longos' }),
  },
  profile: {
    name: t.string({ maxLength: 16, doc: 'vazio = o nome da cor do lutador' }),
  },
});
