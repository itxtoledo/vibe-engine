import { defineScene } from '@vibe-engine/core';
import { LobbyJoin } from '../systems/lobby.system.ts';
import { LobbyStatus } from '../listeners/lobby.listener.ts';
import { status } from '../ui/hud.ui.ts';

/** Cena inicial no navegador, local (não vai para a rede): entra na sala do host. */
export default defineScene({
  systems: [LobbyJoin],
  listeners: [LobbyStatus],
  setup({ spawn }) { spawn('lobby-status', status()); },
});
