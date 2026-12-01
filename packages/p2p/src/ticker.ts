/**
 * Relógio do servidor. Uma aba em segundo plano recebe `setInterval` a no máximo 1 vez por segundo, e o servidor do jogo
 * não pode parar quando o host troca de aba: um Worker não é segurado assim. Sem Worker (ou com CSP que o proíba), cai para `setInterval`.
 */
export function ticker(ms: number, fn: () => void): () => void {
  try {
    const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${ms});`], { type: 'text/javascript' }));
    const worker = new Worker(url);
    worker.onmessage = () => fn();
    return () => { worker.terminate(); URL.revokeObjectURL(url); };
  } catch {
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
  }
}
