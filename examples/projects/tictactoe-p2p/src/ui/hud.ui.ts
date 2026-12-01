import { UiAnchor, UiStyle, UiText, definePrefab } from '@vibe-engine/core';

export const status = definePrefab('hud-status', () => [UiAnchor({ corner: 'top', margin: 6 }), UiText(), UiStyle({ use: 'hud' })]);
export const help = definePrefab('hud-help', (p: { text: string }) => [UiAnchor({ corner: 'bottom', margin: 6 }), UiText({ text: p.text }), UiStyle({ use: 'hud' })]);
