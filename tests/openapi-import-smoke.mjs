import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { parse as parseYaml } from 'yaml';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const petstorePort = await availablePort();
const bridgePort = Number(process.env.OPENAPI_SMOKE_PORT ?? await availablePort());
const bridgeUrl = `http://127.0.0.1:${bridgePort}`;
const scratchRoot = resolve(projectRoot, '.tmp');
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, 'openapi-import-smoke-'));
const spec = resolve(workDirectory, 'petstore.yaml');
const sourceSpec = await readFile(resolve(projectRoot, 'examples/petstore.yaml'), 'utf8');
await writeFile(spec, sourceSpec.replace('http://127.0.0.1:7332', `http://127.0.0.1:${petstorePort}`));
const petstoreChild = spawn(process.execPath, [resolve(projectRoot, 'examples/petstore-server.mjs')], {
  cwd: projectRoot,
  env: { ...process.env, PORT: String(petstorePort) },
  detached: process.platform !== 'win32',
  stdio: ['ignore', 'pipe', 'pipe'],
});
const cliChild = spawn(process.execPath, [
  resolve(projectRoot, 'dist/cli.js'),
  'import-openapi',
  spec,
  '--serve',
  '--port',
  String(bridgePort),
], {
  cwd: projectRoot,
  env: { ...process.env, HOST: '127.0.0.1' },
  detached: process.platform !== 'win32',
  stdio: ['ignore', 'pipe', 'pipe'],
});

let petstoreOutput = '';
let cliOutput = '';
for (const stream of [petstoreChild.stdout, petstoreChild.stderr]) stream.setEncoding('utf8').on('data', (chunk) => { petstoreOutput += chunk; });
for (const stream of [cliChild.stdout, cliChild.stderr]) stream.setEncoding('utf8').on('data', (chunk) => { cliOutput += chunk; });

function isRunning(child) {
  return child.exitCode === null && child.signalCode === null;
}

function signalProcessTree(child, signal) {
  if (process.platform === 'win32') {
    child.kill(signal === 'SIGKILL' ? 'SIGTERM' : signal);
  } else if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
    } catch {
      // The process group may already have exited.
    }
  }
}

async function stop(child) {
  if (!child || !isRunning(child)) return;
  signalProcessTree(child, 'SIGTERM');
  await Promise.race([
    new Promise((resolveExit) => child.once('exit', resolveExit)),
    delay(2000),
  ]);
  if (isRunning(child)) signalProcessTree(child, 'SIGKILL');
}

async function availablePort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not reserve a smoke-test port.');
  const { port } = address;
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  return port;
}

async function waitForServer(url, child, getOutput, label) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (!isRunning(child)) throw new Error(`${label} exited early (${processState(child)}):\n${getOutput()}`);
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // The server is still starting.
    }
    await delay(200);
  }
  throw new Error(`${label} did not become ready after 60 seconds (${processState(child)}):\n${getOutput()}`);
}

function processState(child) {
  if (child.signalCode !== null) return `signal ${child.signalCode}`;
  if (child.exitCode !== null) return `exit ${child.exitCode}`;
  return 'still running';
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${url} returned HTTP ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

const client = new Client({ name: 'openapi-import-smoke', version: '1.0.0' });
try {
  await waitForServer(`http://127.0.0.1:${petstorePort}/pets`, petstoreChild, () => petstoreOutput, 'Pet Store fixture');
  await waitForServer(`${bridgeUrl}/`, cliChild, () => cliOutput, 'OpenAPI CLI bridge');

  const preview = await postJson(`${bridgeUrl}/api/openapi/preview`, { source: spec });
  const operations = preview.operations;
  assert.ok(Array.isArray(operations), 'the OpenAPI preview returns generated operations');
  assert.ok(operations.every((operation) => operation.group === 'Pets'), 'operations are grouped by the documented tag');
  const previewByName = Object.fromEntries(operations.map((operation) => [operation.name, operation]));
  assert.ok(previewByName.list_pets.inputSchema.properties.limit, 'the list tool schema includes its query parameter');
  assert.ok(previewByName.list_pets.inputSchema.properties.filter, 'the list tool schema includes its structured query parameter');
  assert.ok(previewByName.list_pets.inputSchema.properties['X-Request-Id'], 'the list tool schema includes its header parameter');
  assert.ok(previewByName.get_pet.inputSchema.required.includes('petId'), 'the get tool schema requires its path parameter');
  assert.deepEqual(previewByName.create_pet.inputSchema.properties.body.properties.status.enum, ['available', 'adopted'], 'the create tool schema includes its JSON body');

  const fixtureText = await readFile(spec, 'utf8');
  const jsonPreview = await postJson(`${bridgeUrl}/api/openapi/preview`, {
    source: JSON.stringify(parseYaml(fixtureText)),
    filename: 'petstore.json',
  });
  assert.equal(jsonPreview.operations.length, operations.length, 'JSON documents parse into the same operation set');
  const urlPreview = await postJson(`${bridgeUrl}/api/openapi/preview`, {
    source: `http://127.0.0.1:${petstorePort}/openapi.yaml`,
  });
  assert.equal(urlPreview.operations.length, operations.length, 'the importer can download an OpenAPI document URL');

  const tryResult = await postJson(`${bridgeUrl}/api/openapi/try`, {
    source: spec,
    operation: 'list_pets',
    arguments: { limit: 1, filter: { status: 'available' } },
  });
  assert.equal(tryResult.request.method, 'GET');
  const query = new URL(tryResult.request.url).searchParams;
  assert.equal(query.get('limit'), '1', 'preview shows the generated scalar query parameter');
  assert.equal(query.get('filter[status]'), 'available', 'preview serializes deepObject query parameters');
  assert.equal(tryResult.response.body[0].name, 'Mochi', 'try-tool reaches the fixture and returns its response');

  await client.connect(new StreamableHTTPClientTransport(new URL(`${bridgeUrl}/mcp`)));
  const { tools } = await client.listTools();
  assert.deepEqual(new Set(tools.map((tool) => tool.name)), new Set(['list_pets', 'get_pet', 'create_pet']), 'the bridge exposes each imported operation');
  const listSchema = tools.find((tool) => tool.name === 'list_pets').inputSchema;
  assert.ok(listSchema.properties.limit && listSchema.properties['X-Request-Id'], 'the MCP schema preserves query and header inputs');
  assert.ok(tools.find((tool) => tool.name === 'get_pet').inputSchema.properties.petId, 'the MCP schema preserves path inputs');
  assert.ok(tools.find((tool) => tool.name === 'create_pet').inputSchema.properties.body.properties.name, 'the MCP schema preserves JSON-body inputs');

  const listing = await client.callTool({
    name: 'list_pets',
    arguments: { limit: 1, filter: { status: 'available' }, 'X-Request-Id': 'smoke-list' },
  });
  assert.notEqual(listing.isError, true, JSON.stringify(listing));
  assert.ok(JSON.stringify(listing).includes('Mochi'), 'list_pets returns fixture data');

  const pet = await client.callTool({ name: 'get_pet', arguments: { petId: 2 } });
  assert.notEqual(pet.isError, true, JSON.stringify(pet));
  assert.ok(JSON.stringify(pet).includes('Juniper'), 'get_pet substitutes the path argument');

  const created = await client.callTool({
    name: 'create_pet',
    arguments: { body: { name: 'Rex', status: 'available' }, 'X-Request-Id': 'smoke-create' },
  });
  assert.notEqual(created.isError, true, JSON.stringify(created));
  assert.ok(JSON.stringify(created).includes('Rex'), 'create_pet sends the JSON body to the fixture');
  console.log('OpenAPI import smoke passed: previewed and tried an operation, listed generated MCP tools, and invoked query, path, header, and JSON-body requests against the fixture.');
} finally {
  await client.close().catch(() => {});
  await stop(cliChild);
  await stop(petstoreChild);
  await rm(workDirectory, { recursive: true, force: true });
}
