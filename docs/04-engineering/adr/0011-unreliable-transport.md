# ADR-0011 — Transporte sem garantia no browser: WebRTC DataChannel com `node-datachannel`

- **Data:** 2026-12-01
- **Status:** Aceito (spike implementado: `packages/net/src/rtc.ts`, `net.transport: 'webrtc'`).
- **Decide:** como o jogo no browser manda input e recebe snapshots sem o "tranco" do TCP quando a rede perde pacote. É a fase 6 do plano net v2 (`docs/03-architecture/multiplayer-netcode.md`, partes 15 a 21).

## Contexto

- Até aqui, tudo passava pelo WebSocket, que é TCP: um pacote perdido segura todos os de trás até ser retransmitido (~RTT + 200 ms).
- Na bancada (`vibe net bench`, 57±20 ms, 5% de perda), o TCP deu:
  - tranco de até **54 px** no próprio jogador;
  - os outros desenhados até **250 ms** no passado.
- Com datagramas (perdido some, nada espera), as mesmas condições ficam iguais a rede sem perda: tranco de **15 px** e outros a **102 ms**. A engine já suporta isso no `Link` (`datagrams`, `send(m, { reliable: false })`, input redundante, eventos desde o último snapshot confirmado).
- No browser, só dois caminhos dão datagramas: **WebTransport** (HTTP/3, QUIC) e **WebRTC DataChannel** (SCTP sobre DTLS/UDP), com `ordered: false, maxRetransmits: 0`.

## Opções

| | WebRTC + `node-datachannel` | WebTransport + `@fails-components/webtransport` | WebRTC + `werift` |
|---|---|---|---|
| Browser | Todos os atuais, nativo | Chrome e Firefox; Safari incerto | Todos, nativo |
| Certificado | Não precisa (DTLS com certificado próprio, conferido pela impressão digital na sinalização) | Precisa de TLS válido (domínio com HTTPS) ou `serverCertificateHashes` (certificado de até 14 dias, nem todo browser) | Não precisa |
| Servidor Node | Binding da libdatachannel (C++). Binário pronto por plataforma em `optionalDependencies` (glibc e musl, x64/arm64), **sem script de instalação** | Binding da libquiche (C++), via `bindings` | TypeScript puro (sem nativo). Mais pesado; versão nova a cada poucos dias |
| Licença | MPL-2.0 (copyleft fraco: só os arquivos dela) | BSD-3-Clause | MIT |
| Sinalização | Precisa (SDP/ICE): vai pelo WebSocket que já existe | Não precisa | Precisa |
| Rede do servidor | UDP aberto (uma porta com `udpMux`) + IP público anunciado (contêiner) | UDP 443 + certificado | UDP aberto |

## Decisão

- **WebRTC DataChannel**, com **`node-datachannel`** no servidor e o `RTCPeerConnection` nativo no browser (o cliente não ganha dependência).
- **Funciona no deploy de hoje (HTTP em `sslip.io`)**: WebTransport exigiria antes um domínio com HTTPS. Também funciona em todo browser.
- **Sinalização pelo WebSocket da sala.**
  - O cliente (`upgradeLink`) manda a oferta, e o servidor (`acceptRtc`) responde.
  - As mensagens `{ t: 'rtc' }` nunca chegam ao jogo.
  - Enquanto o canal não abre, ou se não abrir (UDP bloqueado, NAT restritivo), tudo segue pelo WebSocket.
- **O código shared não depende de DOM nem de Node:** o construtor do `RTCPeerConnection` é injetado.
- **`node-datachannel` é peer dependency opcional do `@vibe-engine/net`:** só quem usa `net.transport: 'webrtc'` instala.
  - O `vibe build` deixa a biblioteca fora do bundle e instala a mesma versão no Dockerfile.
  - O build também expõe a porta UDP de `net.rtc.ports`.
- **Servidor em contêiner:** `net.rtc.announcedIp` (ou a env `VIBE_RTC_IP`) troca o IP interno pelo público nos candidatos ICE.
- **Uma porta UDP para tudo:** `udpMux: true` com `ports: [p, p]`.

## Consequências

- **O jogo escolhe pelo config:** `transport: 'websocket'` continua o padrão; `'webrtc'` é opção.
- **Mesmo modelo dos testes:** os testes já cobrem o modo sem garantia pelo loopback (`mode: 'unreliable'`). Um teste de ponta a ponta usa WebRTC de verdade em localhost (`websocket.test.ts`).
- **Infra:** liberar UDP na VPS e no proxy/contêiner. O Traefik do Dokploy não passa UDP de WebRTC, então a porta tem de ser publicada direto no contêiner.
- **Fecho dos testes:** `node-datachannel` usa threads nativas. O servidor fecha as conexões no `close()`, e os testes chamam `cleanup()` no fim.
- **Ainda não:**
  - TURN: cliente atrás de NAT simétrico cai para o WebSocket.
  - WebTransport: reavaliar quando o Safari suportar e houver domínio com HTTPS.
  - Medida em rede real: fica para o deploy com UDP aberto.
