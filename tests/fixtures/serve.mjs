import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const fixturePath = fileURLToPath(
  new URL('./property-map.html', import.meta.url),
);
const fixture = await readFile(fixturePath);

createServer((request, response) => {
  if (request.url === '/health') {
    response.writeHead(204).end();
    return;
  }

  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(fixture);
}).listen(47831, '127.0.0.1');
