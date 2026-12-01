/**
 * Multiplayer sem servidor para a vibe-engine: a aba de quem cria a sala é o servidor (`RoomHub`) e os outros entram por um
 * código de sala, por WebRTC, com o [atyha](https://github.com/ngspades/atyha). Ligado por `net: { transport: 'p2p' }` no
 * `vibe.config.ts`; o `vibe dev` e o `vibe build` geram a conexão sozinhos.
 */
export { connectP2p, type P2p, type P2pOptions } from './connect.ts';
export { startP2pHost, type P2pHost, type P2pHostOptions } from './host.ts';
export { channelLink, type ChannelLike } from './channel-link.ts';
export { codeFromUrl, roomUrl } from './room-url.ts';
