import { listRooms, type RoomEntry } from 'atyha';

export type OpenRoom = RoomEntry;

/** Observa as salas públicas do jogo (as dos hosts que escolheram aparecer). Só as que ainda têm vaga. */
export function watchRooms(app: string, onChange: (rooms: OpenRoom[]) => void): { close(): void } {
  const lister = listRooms({ app, onChange: () => onChange(lister.rooms().filter((r) => r.players < r.max)) });
  return { close: () => lister.close() };
}
