/** Componentes de rede que o jogo põe nas entidades (código shared). */
import { defineComponent, t } from '@vibe-engine/core';

/**
 * De quem é a entidade (o lutador, a arma, as balas de um jogador). No cliente desse jogador
 * ela é prevista (resposta na hora). Nos outros clientes, depende de `view`:
 *
 * - `'past'` (padrão): desenhada interpolada entre posições reais do servidor, ~100 ms no
 *   passado. O inimigo desliza em vez de ser corrigido a cada mudança de direção.
 * - `'present'`: desenhada no presente de quem vê, como o próprio jogador. Serve para projéteis:
 *   a bala que vai acertar você está onde o acerto acontece, não ~100 px atrás. Ela nasce no
 *   ponto em que o servidor a mostrou primeiro (o cano que você vê) e alcança o presente em
 *   poucos ticks. Enquanto nenhum snapshot a confirma (a previsão "chuta" que o outro atirou),
 *   fica escondida.
 *
 * Sem `NetOwner`, a entidade segue a simulação prevista.
 */
export const NetOwner = defineComponent('NetOwner', {
  player: t.string({ doc: 'id do jogador na rede (p1, p2...)' }),
  view: t.enum(['past', 'present'] as const, { default: 'past', doc: "nos outros clientes: 'past' interpolada (personagens), 'present' no presente de quem vê (projéteis)" }),
});
