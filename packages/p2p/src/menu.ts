/** A tela antes do jogo: criar sala, entrar por código ou escolher uma sala pública. DOM puro, sem CSS externo. */
import { displayCode } from 'atyha';
import type { OpenRoom } from './watch.ts';

export type Choice =
  | { role: 'host'; password: string; listing: { name: string } | null }
  | { role: 'join'; code: string; password: string };

const STYLE = `
.vibe-p2p{position:fixed;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;background:rgba(244,244,242,.95);font:15px ui-monospace,monospace;color:#1a1a1a}
.vibe-p2p[hidden]{display:none}
.vibe-p2p .card{width:min(360px,calc(100vw - 32px));display:flex;flex-direction:column;gap:10px}
.vibe-p2p h1{margin:0 0 4px;font-size:22px;font-weight:600;letter-spacing:1px;text-transform:uppercase}
.vibe-p2p p{margin:0;color:#5a5a5a;line-height:1.4}
.vibe-p2p input,.vibe-p2p button{font:inherit;padding:9px 11px;border:2px solid #1a1a1a;background:#f4f4f2;color:#1a1a1a;border-radius:0}
.vibe-p2p button{cursor:pointer;background:#1a1a1a;color:#f4f4f2}
.vibe-p2p button.ghost{background:#f4f4f2;color:#1a1a1a}
.vibe-p2p .code{font-size:30px;letter-spacing:3px;text-align:center;padding:8px 0;user-select:all}
.vibe-p2p .error{color:#8a2f27}
.vibe-p2p hr{border:0;border-top:1px solid #c8c8c4;margin:4px 0;width:100%}
.vibe-p2p-share{position:fixed;top:8px;left:8px;z-index:10;font:13px ui-monospace,monospace;padding:6px 10px;border:2px solid #1a1a1a;background:#f4f4f2;color:#1a1a1a;border-radius:0;cursor:pointer}
`;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export interface Menu {
  /** Pergunta o que fazer. `watch` recebe as salas públicas enquanto a tela está aberta. */
  pick(opts: { error?: string; code?: string; watch: (onChange: (rooms: OpenRoom[]) => void) => { close(): void } }): Promise<Choice>;
  /** Mensagem simples (uma ou mais linhas) com botões opcionais. */
  show(title: string, body: string, buttons?: Array<{ id: string; label: string }>): Promise<string | null>;
  /** Sala criada: o código, o link e um botão para entrar no jogo (o host já pode jogar sozinho, o lobby é dele). */
  waitingFor(code: string, listed: boolean, on: { share(): void; play(): void }): void;
  hide(): void;
  /** Botão de compartilhar o link, fixo no canto, depois que o jogo começa. */
  shareButton(onClick: () => void): void;
}

export function createMenu(title: string): Menu {
  const style = document.createElement('style');
  style.textContent = STYLE;
  document.head.append(style);
  const root = document.createElement('div');
  root.className = 'vibe-p2p';
  root.innerHTML = '<div class="card"></div>';
  document.body.append(root);
  const card = root.firstElementChild as HTMLElement;
  const $ = <T extends HTMLElement>(sel: string) => card.querySelector<T>(sel)!;
  const set = (html: string) => { root.hidden = false; card.innerHTML = html; };
  return {
    hide() { root.hidden = true; },
    show(heading, body, buttons = []) {
      set(`<h1>${esc(heading)}</h1><p>${body}</p>${buttons.map((b) => `<button data-id="${esc(b.id)}">${esc(b.label)}</button>`).join('')}`);
      if (!buttons.length) return Promise.resolve(null);
      return new Promise((resolve) => { for (const b of card.querySelectorAll<HTMLElement>('button')) b.onclick = () => resolve(b.dataset.id!); });
    },
    waitingFor(code, listed, on) {
      set(`<h1>sala criada</h1><p>${listed ? 'Ela aparece na lista de salas abertas. ' : ''}Passe este código ou o link para quem vai jogar com você:</p><div class="code">${displayCode(code)}</div><button class="ghost" data-share>compartilhar link</button><button data-play>entrar no jogo</button><p>Fique com esta aba aberta: ela é o servidor do jogo.</p>`);
      $('[data-share]').onclick = on.share;
      $('[data-play]').onclick = on.play;
    },
    shareButton(onClick) {
      const b = document.createElement('button');
      b.className = 'vibe-p2p-share';
      b.textContent = 'compartilhar link';
      b.onclick = onClick;
      document.body.append(b);
    },
    pick(opts) {
      return new Promise((resolve) => {
        set(`<h1>${esc(title)}</h1><p>Multiplayer sem servidor: quem cria a sala é o servidor, e os outros entram pelo código.</p>${opts.error ? `<p class="error">${esc(opts.error)}</p>` : ''}
          <input id="name" placeholder="nome da sala (opcional)" maxlength="32" autocomplete="off">
          <label><input id="public" type="checkbox"> sala pública (aparece na lista)</label>
          <button id="host">criar sala</button><hr>
          <div id="rooms"><p>procurando salas abertas...</p></div>
          <input id="code" placeholder="código da sala (HK4M-7TRW)" autocomplete="off" spellcheck="false" value="${opts.code ? esc(displayCode(opts.code)) : ''}">
          <button id="join" class="ghost">entrar</button>
          <input id="password" type="password" placeholder="senha (opcional)" autocomplete="off">`);
        const password = () => $<HTMLInputElement>('#password').value;
        const watcher = opts.watch((rooms) => {
          $('#rooms').innerHTML = rooms.length ? rooms.map((r) => `<button class="ghost room" data-code="${esc(r.code)}">${esc(r.name || 'sala')} · ${r.players}/${r.max}${r.password ? ' · senha' : ''}</button>`).join('') : '<p>nenhuma sala pública agora</p>';
          for (const b of card.querySelectorAll<HTMLElement>('.room')) b.onclick = () => { watcher.close(); resolve({ role: 'join', code: b.dataset.code!, password: password() }); };
        });
        $('#host').onclick = () => {
          watcher.close();
          const name = $<HTMLInputElement>('#name').value.trim();
          resolve({ role: 'host', password: password(), listing: $<HTMLInputElement>('#public').checked ? { name: name || 'sala' } : null });
        };
        const join = () => { watcher.close(); resolve({ role: 'join', code: $<HTMLInputElement>('#code').value, password: password() }); };
        $('#join').onclick = join;
        $('#code').addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') join(); });
      });
    },
  };
}
