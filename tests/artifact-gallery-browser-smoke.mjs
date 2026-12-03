import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporaryRoot = path.join(repoRoot, '.tmp');
const profilesFile = path.join(temporaryRoot, 'connection-playground-profiles.json');
const artworkFiles = ['copper-dawn.png', 'mint-orbit.png'];
let smokeDirectory;
let app;
let context;
let priorProfiles;

async function startApp() {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts', '--port', '0'], {
    cwd: repoRoot,
    env: { ...process.env, FORCE_COLOR: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  const origin = await new Promise((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => finish(new Error(`App did not start.\n${logs}`)), 30_000);
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      error ? reject(error) : resolve(value);
    };
    child.stdout.on('data', (chunk) => {
      logs += chunk.toString();
      const match = logs.match(/MCP Connection Playground: (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) finish(null, match[1]);
    });
    child.stderr.on('data', (chunk) => { logs += chunk.toString(); });
    child.once('error', (error) => finish(error));
    child.once('exit', (code) => finish(new Error(`App exited before ready (${code}).\n${logs}`)));
  }).catch((error) => {
    child.kill('SIGTERM');
    throw error;
  });
  return { child, origin };
}

try {
  await mkdir(temporaryRoot, { recursive: true });
  smokeDirectory = await mkdtemp(path.join(temporaryRoot, 'artifact-gallery-smoke-'));
  const browserTemporaryDirectory = path.join(smokeDirectory, 'tmp');
  await mkdir(browserTemporaryDirectory, { recursive: true });
  process.env.TMPDIR = browserTemporaryDirectory;
  process.env.TMP = browserTemporaryDirectory;
  process.env.TEMP = browserTemporaryDirectory;
  try { priorProfiles = await readFile(profilesFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }

  const { chromium } = await import('playwright');
  app = await startApp();
  context = await chromium.launchPersistentContext(path.join(smokeDirectory, 'browser-profile'), {
    acceptDownloads: true,
    downloadsPath: path.join(smokeDirectory, 'downloads'),
    headless: true,
  });
  const page = context.pages()[0] ?? await context.newPage();
  await page.goto(app.origin);

  await page.waitForFunction(() => document.querySelector('#connection-label')?.textContent !== 'Connecting');
  await page.locator('#saved-profile').selectOption('');
  await page.locator('#profile-name').fill('Artifact gallery smoke');
  await page.locator('#profile-command').fill(process.execPath);
  await page.locator('#profile-args').fill('examples/image-tools/server.mjs');
  await page.locator('#profile-cwd').fill(repoRoot);
  await page.locator('#connect-button').click();
  await page.waitForFunction(() => document.querySelector('#connection-label')?.textContent === 'Connected', null, { timeout: 20_000 });

  await page.getByRole('option', { name: /create_image_pair/ }).click();
  await page.locator('#run-button').click();
  await page.waitForFunction(() => document.querySelectorAll('.result-image-thumb').length === 2, null, { timeout: 20_000 });
  await page.waitForFunction(() => [...document.querySelectorAll('.result-image-thumb')].every((image) => image.complete && image.naturalWidth > 0));
  assert.match(await page.locator('#result-content').innerText(), /Two original images are ready to preview\./);
  assert.match(await page.locator('.result-image-details').first().innerText(), /create_image_pair · call [a-f0-9]{8}/);
  assert.deepEqual(await page.locator('.result-image-thumb').evaluateAll((images) => images.map((image) => image.alt)), artworkFiles);

  await page.locator('#gallery-tab').click();
  await page.waitForFunction(() => document.querySelectorAll('.artifact-card').length === 2, null, { timeout: 10_000 });
  assert.equal(await page.locator('#gallery-tab-count').innerText(), '2', 'the session gallery lists both returned images');
  for (const file of artworkFiles) {
    const card = page.locator('.artifact-card').filter({ has: page.getByRole('img', { name: file }) });
    assert.match(await card.innerText(), /create_image_pair · call [a-f0-9]{8}/, `${file} should retain its tool-call provenance`);
    await page.getByLabel(`Select ${file} to compare`).check();
  }

  await page.getByRole('button', { name: 'Compare selected' }).click();
  await page.locator('#artifact-viewer').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.comparison-image').count(), 2, 'comparison shows both selected images');
  await page.locator('#close-artifact-dialog').click();

  await page.getByRole('button', { name: `Open ${artworkFiles[0]}` }).click();
  await page.waitForFunction(() => document.querySelector('.artifact-viewer-image')?.naturalWidth > 0);
  await page.locator('.artifact-zoom-slider').evaluate((slider) => {
    slider.value = '150';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.equal(await page.locator('.artifact-viewer-image').evaluate((image) => image.style.transform), 'scale(1.5)');
  await page.locator('#close-artifact-dialog').click();

  for (const file of artworkFiles) {
    const card = page.locator('.artifact-card').filter({ has: page.getByRole('img', { name: file }) });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      card.getByRole('link', { name: 'Download original' }).click(),
    ]);
    const destination = path.join(smokeDirectory, `downloaded-${file}`);
    await download.saveAs(destination);
    const original = await readFile(path.join(repoRoot, 'examples/image-tools/assets', file));
    assert.deepEqual(await readFile(destination), original, `${file} downloads byte-for-byte as the original`);
  }

  console.log('Artifact Gallery smoke passed: connected the real app to the image MCP server, previewed and compared both images, opened full-size views, and downloaded the original PNGs.');
} finally {
  await context?.close().catch(() => {});
  if (app?.child && app.child.exitCode === null) {
    app.child.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => app.child.once('exit', resolve)),
      delay(2_000),
    ]);
    if (app.child.exitCode === null) app.child.kill('SIGKILL');
  }
  if (priorProfiles) await writeFile(profilesFile, priorProfiles);
  else await rm(profilesFile, { force: true });
  if (smokeDirectory) await rm(smokeDirectory, { recursive: true, force: true });
}
