import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const pets = [
  { id: 1, name: 'Mochi', status: 'available' },
  { id: 2, name: 'Juniper', status: 'adopted' },
];
let nextId = 3;
const openApiDocument = await readFile(new URL('./petstore.yaml', import.meta.url), 'utf8');

function send(response, status, value, requestId) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    ...(requestId ? { 'x-request-id': requestId } : {}),
  });
  response.end(JSON.stringify(value));
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const requestId = request.headers['x-request-id'];

  if (request.method === 'GET' && url.pathname === '/openapi.yaml') {
    response.writeHead(200, { 'content-type': 'application/yaml; charset=utf-8' });
    response.end(openApiDocument.replace('http://127.0.0.1:7332', `http://127.0.0.1:${port}`));
    return;
  }

  if (request.method === 'GET' && url.pathname === '/pets') {
    const requestedLimit = Number(url.searchParams.get('limit'));
    const result = Number.isInteger(requestedLimit) && requestedLimit > 0
      ? pets.slice(0, requestedLimit)
      : pets;
    send(response, 200, result, requestId);
    return;
  }

  if (request.method === 'GET' && /^\/pets\/\d+$/.test(url.pathname)) {
    const pet = pets.find(({ id }) => id === Number(url.pathname.split('/').at(-1)));
    send(response, pet ? 200 : 404, pet ?? { error: 'Pet not found' }, requestId);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/pets') {
    let body = '';
    for await (const chunk of request) body += chunk;
    let input;
    try {
      input = JSON.parse(body);
    } catch {
      send(response, 400, { error: 'Expected a JSON body' }, requestId);
      return;
    }
    if (typeof input.name !== 'string' || input.name.length === 0) {
      send(response, 400, { error: 'name is required' }, requestId);
      return;
    }
    const pet = { id: nextId++, name: input.name, status: input.status ?? 'available' };
    pets.push(pet);
    send(response, 201, pet, requestId);
    return;
  }

  send(response, 404, { error: 'Route not found' }, requestId);
});

const port = Number(process.env.PORT ?? 7332);
server.listen(port, '127.0.0.1', () => {
  console.log(`Pet store fixture: http://127.0.0.1:${port}`);
});
