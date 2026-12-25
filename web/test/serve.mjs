// Serves dist/ with a local relay: node test/serve.mjs <port> <public key>
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
const [port = '8088', key] = process.argv.slice(2);
const dist = new URL('../dist/', import.meta.url).pathname;
const type = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' };
createServer(async (q, r) => {
  const p = q.url.split('?')[0] === '/' ? 'index.html' : q.url.split('?')[0].replace(/[^\w.]/g, '');
  if (p === 'config.js' && key) { r.setHeader('content-type', 'text/javascript'); return r.end(`window.ALTAIR=${JSON.stringify({ key, expose: true, idServer: 'ws://127.0.0.1:21118', relayServer: 'ws://127.0.0.1:21119' })}`); }
  try { const b = await readFile(dist + p); r.setHeader('content-type', type[p.split('.').pop()] ?? 'text/plain'); r.end(b); } catch { r.statusCode = 404; r.end(); }
}).listen(+port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port));
