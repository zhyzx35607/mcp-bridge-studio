import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = await availablePort();
const fixturePort = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const scratchRoot = resolve(projectRoot, '.tmp');
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, 'openapi-browser-smoke-'));
const fixture = resolve(workDirectory, 'petstore.yaml');
const fixtureText = await readFile(resolve(projectRoot, 'examples/petstore.yaml'), 'utf8');
await writeFile(fixture, fixtureText.replace('http://127.0.0.1:7332', `http://127.0.0.1:${fixturePort}`));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, '.cache/playwright');
const { chromium } = await import('playwright');
const fixtureChild = spawn(process.execPath, [resolve(projectRoot, 'examples/petstore-server.mjs')], {
  cwd: projectRoot,
  env: { ...process.env, PORT: String(fixturePort) },
  detached: process.platform !== 'win32',
  stdio: ['ignore', 'pipe', 'pipe'],
});
const appChild = spawn(process.execPath, ['--import', 'tsx', resolve(projectRoot, 'src/server.ts')], {
  cwd: projectRoot,
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
  detached: process.platform !== 'win32',
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
for (const child of [fixtureChild, appChild]) {
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
}
let browser;

function signalProcessTree(child, signal) {
  if (process.platform === 'win32') child.kill(signal === 'SIGKILL' ? 'SIGTERM' : signal);
  else if (child.pid !== undefined) {
    try { process.kill(-child.pid, signal); } catch { /* The process group may already have exited. */ }
  }
}

function processState(child) {
  if (child.signalCode !== null) return `signal ${child.signalCode}`;
  if (child.exitCode !== null) return `exit ${child.exitCode}`;
  return 'still running';
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  signalProcessTree(child, 'SIGTERM');
  await Promise.race([new Promise((resolveExit) => child.once('exit', resolveExit)), delay(2000)]);
  if (child.exitCode === null && child.signalCode === null) signalProcessTree(child, 'SIGKILL');
}

async function availablePort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not reserve a smoke-test port.');
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}

try {
  let ready = false;
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (fixtureChild.exitCode !== null || fixtureChild.signalCode !== null || appChild.exitCode !== null || appChild.signalCode !== null) {
      throw new Error(`A local server exited early (fixture ${processState(fixtureChild)}, app ${processState(appChild)}):\n${output}`);
    }
    try {
      if ((await fetch(`${baseUrl}/api/playground/state`)).ok && (await fetch(`http://127.0.0.1:${fixturePort}/pets`)).ok) {
        ready = true;
        break;
      }
    } catch { /* The local servers are still starting. */ }
    await delay(200);
  }
  assert.ok(ready, `Local servers did not become ready after 60 seconds (fixture ${processState(fixtureChild)}, app ${processState(appChild)}):\n${output}`);

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto(baseUrl);
  await page.locator('#openapi-tab').click();
  await page.locator('#openapi-file').setInputFiles(fixture);
  await page.locator('#openapi-preview').click();
  const getPet = page.locator('.openapi-operation').filter({ hasText: 'get_pet' });
  await getPet.waitFor({ state: 'visible' });
  await getPet.click();
  await page.locator('[data-openapi-name="petId"]').fill('1');
  assert.equal(await page.locator('#openapi-launch').isDisabled(), true, 'launch stays disabled before trying an operation');
  await page.locator('#openapi-try').click();
  await page.locator('#openapi-launch:not([disabled])').waitFor();
  const outputText = await page.locator('#openapi-output-content').innerText();
  assert.ok(outputText.includes('GET') && outputText.includes('/pets/1'), 'the panel shows the generated HTTP request');
  assert.ok(outputText.includes('HTTP 200') && outputText.includes('Mochi'), 'the panel shows the fixture response');
  assert.equal((await fetch(`${baseUrl}/api/tools`)).status, 503, 'generated tools are not exposed before launch');
  const launchResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith('/api/openapi/launch') && response.request().method() === 'POST');
  await page.locator('#openapi-launch').click();
  const launchResponse = await launchResponsePromise;
  assert.equal(launchResponse.status(), 200, 'the UI successfully enables the local bridge');
  const toolsResponse = await fetch(`${baseUrl}/api/tools`);
  assert.equal(toolsResponse.status, 200, 'the UI enables the local bridge after a successful try');
  const { tools } = await toolsResponse.json();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ['create_pet', 'get_pet', 'list_pets']);
  console.log('OpenAPI browser smoke passed: selected an operation, inspected its request and response, then enabled the MCP bridge.');
} finally {
  await browser?.close().catch(() => {});
  await stop(appChild);
  await stop(fixtureChild);
  await rm(workDirectory, { recursive: true, force: true });
}
