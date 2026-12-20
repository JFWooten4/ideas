import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';

const port = Number(process.env.PORT || 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535');
const files = new Map([
  ['/', ['viewer.html', 'text/html']],
  ['/viewer.css', ['viewer.css', 'text/css']],
  ['/viewer.mjs', ['viewer.mjs', 'text/javascript']],
  ['/protocol.mjs', ['protocol.mjs', 'text/javascript']],
]);
const headers = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
};

createServer(async (request, response) => {
  const known = files.get(request.url);
  if (!known || !['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(404, headers).end();
    return;
  }
  const [name, mime] = known;
  try {
    const bytes = await readFile(new URL(name, import.meta.url));
    response.writeHead(200, {...headers, 'Content-Type': `${mime}; charset=utf-8`});
    response.end(request.method === 'GET' ? bytes : undefined);
  } catch {
    response.writeHead(500, headers).end();
  }
}).listen(port, '127.0.0.1', () => console.log(`PDF verification viewer: http://127.0.0.1:${port}`));
