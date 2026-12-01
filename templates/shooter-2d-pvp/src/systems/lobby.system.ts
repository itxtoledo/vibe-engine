import { UiButton, UiChanged, UiClicked, UiInput, UiSubmitted, UiText, defineListener, defineSystem, type World } from '@vibe-engine/core';
import { NetFailed, NetJoinRoom, NetListRooms, NetRoomsListed, type RoomInfo } from '@vibe-engine/net';
import { roomButton } from '../ui/lobby.ui.ts';
import { PlayerSave } from '../saves/player.save.ts';

/** Pede a lista de salas ao abrir e a cada 2 s (a resposta chega como `NetRoomsListed`). */
export const LobbyRefresh = defineSystem('lobby.refresh', {
  stage: 'update',
  every: { seconds: 2 },
  update({ emit }) { emit(NetListRooms, {}); },
});

/** Lista recebida: um botão por sala aberta (`lobby/rooms/<id>`), com jogadores e regras. */
export const LobbyRooms = defineListener('lobby.rooms', (on) => {
  on(NetRoomsListed, ({ rooms }, { world }) => {
    // Atualiza os botões que já existem (despawn + spawn do mesmo id no mesmo passo colidiria), cria os novos, tira os de salas fechadas.
    const ids = new Set(rooms.map((r) => `lobby/rooms/${r.id}`));
    for (const e of world.query()) if (e.id.startsWith('lobby/rooms/') && !ids.has(e.id)) world.despawn(e.id);
    for (const r of rooms) {
      const id = `lobby/rooms/${r.id}`;
      const button = { label: describe(r), disabled: r.players >= r.maxPlayers };
      if (world.exists(id)) Object.assign(world.entity(id).write(UiButton), button);
      else world.spawn(id, roomButton(button));
    }
    world.entity('lobby/status').write(UiText).text = rooms.length ? `${rooms.length} sala${rooms.length > 1 ? 's' : ''} aberta${rooms.length > 1 ? 's' : ''}` : 'nenhuma sala aberta';
  });
  on(NetFailed, ({ message }, { world }) => { world.entity('lobby/status').write(UiText).text = `não deu: ${message}`; });
});

function describe(r: RoomInfo): string {
  const rules = r.rules as { killLimit: number; lowGravity: boolean };
  return `${r.name}  ·  ${r.players}/${r.maxPlayers}  ·  ${rules.killLimit} abates${rules.lowGravity ? ', gravidade baixa' : ''}`;
}

/** O perfil que vai com a entrada: o nome do campo (o servidor limpa e valida pelo `profile` da sala). */
const profile = (world: World) => ({ name: world.entity('lobby/name').read(UiInput).value });

/** Botões → pedidos de entrada (o runtime de rede atende e a cena da sala abre). Enter no nome = entrar rápido. O nome digitado vai para o save. */
export const LobbyActions = defineSystem('lobby.actions', {
  stage: 'update',
  reads: [UiClicked, UiChanged, UiSubmitted],
  update({ events, emit, world, saves }) {
    for (const { entity, value } of events.read(UiChanged)) if (entity === 'lobby/name') saves.save(PlayerSave, 'default', { name: value.trim() });
    for (const { entity } of events.read(UiSubmitted)) if (entity === 'lobby/name') emit(NetJoinRoom, { type: 'arena', profile: profile(world) });
    for (const { entity } of events.read(UiClicked)) {
      if (entity === 'lobby/quick') emit(NetJoinRoom, { type: 'arena', profile: profile(world) });
      else if (entity === 'lobby/classic') emit(NetJoinRoom, { create: { type: 'arena', name: 'Clássica', rules: { killLimit: 10 } }, profile: profile(world) });
      else if (entity === 'lobby/blitz') emit(NetJoinRoom, { create: { type: 'arena', name: 'Rápida', rules: { killLimit: 3, lowGravity: true, respawnSeconds: 1 } }, profile: profile(world) });
      else if (entity.startsWith('lobby/rooms/')) emit(NetJoinRoom, { room: entity.slice('lobby/rooms/'.length), profile: profile(world) });
    }
  },
});
