# Exemplos conceituais

**Atenção:** `@vibe-engine/engine` ainda não existe. Estes projetos mostram como seria um jogo feito em vibe-engine: estrutura de arquivos, API proposta, testes, configuração de agentes. Servem para discutir e especificar a API antes de implementar. A exceção é a lógica pura do voxel (`src/shared/world`, `src/client/meshing`), que é TS comum e foi testada.

| Projeto | O que mostra | Para quem |
|---|---|---|
| [`projects/voxel-sandbox`](projects/voxel-sandbox) | **Exemplo principal.** Mundo de blocos 3D multiplayer: shared/server/client, predição, ops replicáveis, servidor local para single-player, workers, resources, save particionado, menus, testes de rede e performance. | Ver tudo que a engine faz |
| [`projects/coin-run-2d`](projects/coin-run-2d) | Plataforma 2D: menu, opções, pausa, save com migração, listeners, replay, UI testável. | Primeiro contato; 2D |
| [`projects/tictactoe-p2p`](projects/tictactoe-p2p) | **Executável.** Jogo da velha P2P sem servidor, com o pacote opcional [`@vibe-engine/p2p`](../packages/p2p): o menor multiplayer da engine. | Multiplayer sem backend, por turnos |

Guia de conceitos e fluxo: `docs/01-product/developer-experience.md`. Inventário de subsistemas: `docs/03-architecture/engine-feature-map.md`.
