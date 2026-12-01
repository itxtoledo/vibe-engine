import { UiText, defineListener } from '@vibe-engine/core';
import { NetFailed } from '@vibe-engine/net';

/** Por que ainda não entrou (sala cheia, versão diferente...). */
export const LobbyStatus = defineListener('lobby.status', (on) => {
  on(NetFailed, ({ message }, { world }) => { world.entity('lobby-status').write(UiText).text = message; });
});
