import { parseCode } from 'atyha';

/** Link da sala: a mesma página com `#sala=HK4M7TRW`. Fica no fragmento, que o navegador nunca manda a nenhum servidor. */
export function roomUrl(base: string, code: string): string {
  const url = new URL(base);
  url.hash = `sala=${code}`;
  return url.href;
}

/** O código de sala que a URL traz (`#sala=...`), na forma canônica, ou null. */
export function codeFromUrl(url: string): string | null {
  const value = new URLSearchParams(new URL(url).hash.slice(1)).get('sala');
  return value ? parseCode(value) : null;
}
