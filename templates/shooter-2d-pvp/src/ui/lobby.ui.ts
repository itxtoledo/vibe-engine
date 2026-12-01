import { UiAnchor, UiButton, UiFocus, UiInput, UiStack, UiStyle, UiText, definePrefab } from '@vibe-engine/core';

/** Lobby: título, nome do jogador (vem do save), salas abertas (botões criados pelo `lobby.rooms`), entrar rápido e criar com presets. */
export const lobbyPanel = definePrefab('lobby', (p: { name: string }) => ({
  components: [UiAnchor({ corner: 'center' }), UiStack({ gap: 8, align: 'stretch' }), UiStyle({ use: 'panel' }), UiFocus()],
  children: {
    title: [UiText({ text: 'shooter 2d pvp' }), UiStyle({ use: 'title' })],
    name: [UiInput({ value: p.name, placeholder: 'seu nome', maxLength: 16 })],
    status: [UiText({ text: 'procurando salas...' }), UiStyle({ use: 'muted' })],
    rooms: [UiStack({ gap: 6, align: 'stretch' })],
    quick: [UiButton({ label: 'entrar rápido' })],
    classic: [UiButton({ label: 'sala clássica · 10 abates' })],
    blitz: [UiButton({ label: 'sala rápida · 3 abates' })],
  },
}));

export const roomButton = definePrefab('lobby-room', (p: { label: string; disabled: boolean }) => [UiButton({ label: p.label, disabled: p.disabled })]);
