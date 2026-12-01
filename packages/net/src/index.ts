/**
 * Multiplayer (RFC-004, perfil realtime-authoritative): servidor autoritativo,
 * cliente com predição e reconciliação, transporte trocável e rede emulada.
 * Código shared: sem DOM e sem Node (o WebSocket do servidor fica em outro entry).
 */
export { PROTOCOL, prefixed, type ClientMessage, type ServerMessage, type Link } from './protocol.ts';
export { NetPlayerJoined, NetPlayerLeft, NetPlayerAway, NetPlayerBack } from './events.ts';
export { createNetServer, type NetServer, type NetServerOptions } from './server.ts';
export { createNetClient, type NetClient, type NetClientOptions } from './client.ts';
export { createClock, createLoopback, type NetClock, type LinkConditions } from './loopback.ts';
export { connectWebSocket } from './websocket.ts';
export { upgradeLink, acceptRtc, type RtcOptions } from './rtc.ts';
export { defineRoom, MAX_PROFILE_BYTES, NetListRooms, NetJoinRoom, NetRoomsListed, NetJoined, NetFailed, NetLeaveRoom, NetConnection, type RoomDef, type RoomInfo, type RoomParams } from './room.ts';
export { createRoomHub, type RoomHub, type RoomHubOptions } from './hub.ts';
export { createRoomClient, type RoomClient, type RoomClientOptions, type RoomSession } from './room-client.ts';
export { netDebugLines } from './debug.ts';
export { NetOwner } from './components.ts';
