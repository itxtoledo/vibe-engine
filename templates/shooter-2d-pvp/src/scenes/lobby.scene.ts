import { defineScene } from '@vibe-engine/core';
import { LobbyActions, LobbyRefresh, LobbyRooms } from '../systems/lobby.system.ts';
import { lobbyPanel } from '../ui/lobby.ui.ts';
import { PlayerSave } from '../saves/player.save.ts';

/** Cena inicial no browser: local (não vai para a rede). Escolher uma sala abre a cena `arena` com as regras dela; o nome vai junto como perfil. */
export default defineScene({
  systems: [LobbyRefresh, LobbyActions],
  listeners: [LobbyRooms],
  setup({ spawn, saves }) { spawn('lobby', lobbyPanel({ name: saves.load(PlayerSave).name })); },
});
