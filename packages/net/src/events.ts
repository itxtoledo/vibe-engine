/** Eventos de rede que o jogo escuta (código shared: roda no servidor; o cliente recebe o resultado no snapshot). */
import { defineEvent } from '@vibe-engine/core';

/** `profile`: o que o cliente mandou ao entrar, já validado pelo `profile` da sala (sempre presente quando vem do servidor). */
export const NetPlayerJoined = defineEvent<{ player: string; profile?: Record<string, unknown> }>('net.player-joined');
export const NetPlayerLeft = defineEvent<{ player: string }>('net.player-left');
/** Caiu: o jogador fica na sala por um tempo (lutador parado), esperando voltar. */
export const NetPlayerAway = defineEvent<{ player: string }>('net.player-away');
/** Voltou a tempo, como o mesmo jogador. */
export const NetPlayerBack = defineEvent<{ player: string; profile?: Record<string, unknown> }>('net.player-back');
