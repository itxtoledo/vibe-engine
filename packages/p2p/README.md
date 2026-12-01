# @vibe-engine/p2p

Multiplayer **sem servidor** para a vibe-engine: a aba de quem cria a sala roda o servidor (`RoomHub`) e os outros entram por um código de sala, por WebRTC, com o [atyha](https://github.com/ngspades/atyha). Opcional: sem `transport: 'p2p'` no config, nada muda.

```ts
// vibe.config.ts
export default defineConfig({
  // ...
  net: { transport: 'p2p', p2p: { app: 'meu-jogo-3f9a6c1e7b2d4a80' } }, // id longo e aleatório, gerado uma vez
});
```

```sh
pnpm add @vibe-engine/p2p
pnpm dev   # sem servidor: abra em duas abas; uma cria a sala, a outra entra pelo código (ou pela lista de salas públicas)
```

O jogo continua usando o lobby e os eventos de sala de sempre (`NetListRooms`, `NetJoinRoom`, `*.room.ts`...). O `vibe dev` e o `vibe build` geram a tela inicial (criar sala, entrar por código, salas públicas, compartilhar link e QR code) e a conexão. Detalhes e limites: `docs/03-architecture/multiplayer-netcode.md`.

Peças (para quem monta a própria entrada): `connectP2p(world, opts)`, `startP2pHost(...)`, `channelLink(channel)`, `roomUrl`/`codeFromUrl`.

Licença: MIT OR Apache-2.0.
