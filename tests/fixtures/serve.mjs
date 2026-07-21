import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fixturePath = fileURLToPath(
  new URL('./property-map.html', import.meta.url),
);
const immoscoutFixturePath = fileURLToPath(
  new URL('./immoscout-map.html', import.meta.url),
);
const fixture = await readFile(fixturePath);
const immoscoutFixture = await readFile(immoscoutFixturePath);
const regionPackDirectory = fileURLToPath(
  new URL('./region-pack/', import.meta.url),
);

createServer(async (request, response) => {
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

  if (request.url?.startsWith('/region-packs/fictional-northstar/v1/')) {
    const fileName = path.basename(request.url);
    const contentType = fileName.endsWith('.json')
      ? 'application/json; charset=utf-8'
      : 'application/vnd.mapbox-vector-tile';
    try {
      const body = await readFile(path.join(regionPackDirectory, fileName));
      response.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
      });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
    return;
  }

  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(fixture);
}).listen(47831, '127.0.0.1');
