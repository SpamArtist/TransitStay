import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const fixturePath = fileURLToPath(
  new URL('./property-map.html', import.meta.url),
);
const immoscoutFixturePath = fileURLToPath(
  new URL('./immoscout-map.html', import.meta.url),
);
const fixture = await readFile(fixturePath);
const immoscoutFixture = await readFile(immoscoutFixturePath);

createServer((request, response) => {
  if (request.url === '/health') {
    response.writeHead(204).end();
    return;
  }

  if (request.url === '/immobilienscout24') {
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    response.end(immoscoutFixture);
    return;
  }

  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(fixture);
}).listen(47831, '127.0.0.1');
