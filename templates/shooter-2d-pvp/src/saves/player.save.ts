import { defineSave, t } from '@vibe-engine/core';

/** O jogador neste browser: o nome digitado no lobby volta preenchido na próxima visita. */
export const PlayerSave = defineSave('player', {
  version: 1,
  schema: {
    name: t.string({ maxLength: 16, doc: 'nome mostrado acima do lutador e no placar' }),
  },
});
