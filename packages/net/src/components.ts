/** Componentes de rede que o jogo põe nas entidades (código shared). */
import { defineComponent, t } from '@vibe-engine/core';

/**
 * De quem é a entidade (o lutador, a arma, as balas de um jogador). No cliente desse jogador
 * ela é prevista (resposta na hora); nos outros clientes ela é desenhada interpolada entre
 * posições reais do servidor, ~100 ms no passado: o inimigo desliza em vez de ser corrigido
 * a cada mudança de direção. Sem `NetOwner`, a entidade segue a simulação prevista.
 */
export const NetOwner = defineComponent('NetOwner', {
  player: t.string({ doc: 'id do jogador na rede (p1, p2...)' }),
});
