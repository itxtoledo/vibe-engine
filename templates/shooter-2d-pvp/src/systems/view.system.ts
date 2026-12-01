import { UiText, defineListener, defineSystem } from '@vibe-engine/core';
import { NetConnection, NetLeaveRoom } from '@vibe-engine/net';
import { Camera2D } from '@vibe-engine/2d';
import { Fighter } from '../components/fighter.component.ts';
import { Arena, Connection, Gun } from '../components/gun.component.ts';

/** Câmera e HUD são de cada cliente (`net: 'local'`): seguem e mostram o lutador de `localPlayer`. */
const WEAPON_NAMES: Record<string, string> = { pistol: 'pistola', rifle: 'rifle' };

export const LocalView = defineSystem('view.local', {
  stage: 'update',
  update({ world, localPlayer, input, emit }) {
    if (input.pressed('leave')) emit(NetLeaveRoom, {}); // Esc: o runtime de rede sai da sala e abre o lobby
    const mine = `fighter-${localPlayer}`;
    const cam = world.entity('camera');
    if (cam.read(Camera2D).follow !== mine && world.exists(mine)) cam.write(Camera2D).follow = mine;
    const text = (id: string, value: string) => { if (world.exists(id) && world.entity(id).read(UiText).text !== value) world.entity(id).write(UiText).text = value; };
    const fighters = world.query(Fighter).map((e) => e.read(Fighter));
    const me = world.exists(mine) ? world.entity(mine).read(Fighter) : null;
    const weapon = world.exists(`gun-${localPlayer}`) ? WEAPON_NAMES[world.entity(`gun-${localPlayer}`).read(Gun).weapon] : '';
    text('hud/hp', me ? `${'■'.repeat(me.hp)}${'□'.repeat(me.maxHp - me.hp)}  ${weapon}` : '');
    const arena = world.entity('arena').read(Arena);
    const winner = fighters.find((f) => f.owner === arena.winner);
    const reconnecting = world.entity('connection').read(Connection).status === 'reconnecting';
    text('waiting', reconnecting ? 'conexão caiu: reconectando...' : arena.status === 'over' ? `${winner?.owner === localPlayer ? 'você venceu!' : `${winner?.name ?? '?'} venceu`}  ·  nova partida em ${Math.ceil(arena.resetIn / 60)}`
      : !me ? 'conectando...' : me.respawn > 0 ? `renascendo em ${Math.ceil(me.respawn / 60)}` : fighters.length < 2 ? 'abra outra aba para ter um rival' : '');
    // Placar: abates/mortes por jogador, você marcado; a primeira linha diz até quantos abates vai a partida.
    text('hud/board', [`até ${arena.killLimit}`, ...[...fighters].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths).map((f) => `${f.owner === localPlayer ? '› ' : ''}${f.name} ${f.kills}/${f.deaths}`)].join('\n'));
  },
});

/** Conexão caiu/voltou: o runtime de rede avisa por evento; a HUD lê o estado. */
export const ConnectionStatus = defineListener('view.connection', (on) => {
  on(NetConnection, ({ status }, { world }) => { world.entity('connection').write(Connection).status = status; });
});
