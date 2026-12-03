import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const notesServer = resolve(projectRoot, "examples/resource-packs/server.mjs");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const scratchRoot = resolve(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "resource-packs-smoke-"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
const { chromium } = await import("playwright");
const child = spawn(process.execPath, ["--import", "tsx", resolve(projectRoot, "src/server.ts")], {
  cwd: workDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
child.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
child.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
let browser;

function signalProcessTree(target, signal) {
  if (process.platform === "win32") {
    target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* The process group may already have exited. */ }
  }
}

async function waitForApp() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Node app exited early:\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* The app is still starting. */ }
    await delay(200);
  }
  throw new Error(`Node app did not become ready:\n${appOutput}`);
}

try {
  await waitForApp();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(baseUrl);
  await page.locator("#profile-name").fill("Notes Library");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(notesServer);
  await page.locator("#profile-cwd").fill(projectRoot);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.locator("#connection-label").getByText("Connected").waitFor({ timeout: 15_000 });

  await page.goto(`${baseUrl}/reading-packs/`);
  await page.locator("#resource-search").waitFor({ state: "visible" });
  const uris = [
    "notes://library/01-start-here.md",
    "notes://library/02-field-notes.txt",
    "notes://library/03-reading-offline.md",
  ];
  for (const uri of uris) {
    const addButton = page.locator(`button[data-action="add-resource"][data-uri="${uri}"]`);
    await addButton.waitFor({ state: "visible" });
    await addButton.click();
    await page.locator(`article.pack-section[data-uri="${uri}"]`).waitFor({ state: "visible" });
  }

  await page.locator("#pack-title").fill("Field Guide: Offline Notes");
  const sections = page.locator("article.pack-section");
  const lastSection = page.locator(`article.pack-section[data-uri="${uris[2]}"]`);
  await lastSection.locator('button[data-action="move-up"]').click();
  await lastSection.locator('button[data-action="move-up"]').click();
  const order = await page.locator("article.pack-section").evaluateAll((items) => items.map((item) => item.dataset.uri));
  assert.deepEqual(order, [uris[2], uris[0], uris[1]], "the browser section controls reorder actual resource previews");
  assert.equal(await sections.count(), 3, "all three selected resources have previews");
  const previews = await page.locator(".section-preview").allTextContents();
  assert.ok(previews[0].includes("An offline reading pack should contain"), "the first preview contains the actual third Markdown document");
  assert.ok(previews[1].includes("This is the first note in the local reading library"), "the second preview contains the actual first Markdown document");
  assert.ok(previews[2].includes("The pack keeps the original server"), "the third preview contains the actual plain text document");

  const saveResponse = page.waitForResponse((response) => response.url().endsWith("/api/resource-packs") && response.request().method() === "POST");
  await page.locator("#save-pack").click();
  await saveResponse;
  const saved = await page.evaluate(async () => {
    const response = await fetch("/api/resource-packs");
    if (!response.ok) throw new Error(`Saved packs returned HTTP ${response.status}`);
    return response.json();
  });
  const pack = saved.packs.find((candidate) => candidate.title === "Field Guide: Offline Notes");
  assert.ok(pack, "the UI saves a reusable pack definition");
  assert.deepEqual(pack.sections.map((section) => section.uri), order, "the saved definition preserves browser section order");

  const downloadDirectory = resolve(workDirectory, "downloads");
  await mkdir(downloadDirectory, { recursive: true });
  const htmlDownload = page.waitForEvent("download");
  await page.locator("#download-html").click();
  const htmlFile = await htmlDownload;
  const htmlPath = resolve(downloadDirectory, htmlFile.suggestedFilename());
  await htmlFile.saveAs(htmlPath);
  const html = await readFile(htmlPath, "utf8");
  assert.ok(html.includes("Field Guide: Offline Notes"), "HTML export includes the pack title");
  assert.ok(html.includes("notes://library/03-reading-offline.md"), "HTML export identifies the source resource");
  assert.ok(!/\b(?:src|href)=["']https?:/i.test(html), "HTML export has no remote assets");

  const markdownDownload = page.waitForEvent("download");
  await page.locator("#download-markdown").click();
  const markdownFile = await markdownDownload;
  const markdownPath = resolve(downloadDirectory, markdownFile.suggestedFilename());
  await markdownFile.saveAs(markdownPath);
  const markdown = await readFile(markdownPath, "utf8");
  assert.ok(markdown.includes("Field Guide: Offline Notes"), "Markdown export includes the pack title");
  assert.ok(markdown.indexOf("Reading offline") < markdown.indexOf("Start here"), "Markdown export follows the arranged section order");
  assert.ok(markdown.includes("notes://library/02-field-notes.txt"), "Markdown export includes the source URI");
  assert.ok(markdown.includes("Contents"), "Markdown export includes a contents list");

  const offlineContext = await browser.newContext();
  await offlineContext.setOffline(true);
  const offlinePage = await offlineContext.newPage();
  const unexpectedRequests = [];
  offlinePage.on("request", (request) => {
    if (/^https?:/i.test(request.url())) unexpectedRequests.push(request.url());
  });
  await offlinePage.goto(pathToFileURL(htmlPath).href);
  const offlineText = await offlinePage.locator("body").innerText();
  assert.ok(offlineText.includes("An offline reading pack should contain"), "offline HTML retains the first document body");
  assert.ok(offlineText.includes("This is the first note in the local reading library"), "offline HTML retains the second document body");
  assert.ok(offlineText.includes("The pack keeps the original server and resource URI"), "offline HTML retains the third document body");
  assert.ok(offlineText.includes("Notes Library"), "offline HTML keeps readable server references");
  assert.ok(offlineText.includes("notes://library/01-start-here.md"), "offline HTML keeps readable resource references");
  assert.ok(offlineText.includes('<script>document.body.dataset.injected = "yes"</script>'), "text content is readable after HTML escaping");
  assert.equal(await offlinePage.locator("script").count(), 0, "resource text cannot become executable HTML");
  const internalLinks = await offlinePage.locator('a[href^="#"]').evaluateAll((links) => links.map((link) => ({ href: link.getAttribute("href"), exists: Boolean(document.querySelector(link.getAttribute("href"))) })));
  assert.ok(internalLinks.length >= 3, "offline HTML includes a clickable contents list");
  assert.ok(internalLinks.every((link) => link.exists), "contents links point to sections in the same file");
  assert.deepEqual(unexpectedRequests, [], "opening the HTML while offline requires no network requests");

  await offlineContext.close();
  await context.close();
  console.log("Resource packs smoke passed: connected the local notes MCP server in the browser, previewed and reordered three files, saved and downloaded HTML/Markdown, and read every HTML section offline.");
} finally {
  await browser?.close().catch(() => {});
  if (child.exitCode === null) {
    signalProcessTree(child, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2000)]);
    signalProcessTree(child, "SIGKILL");
  }
  await rm(workDirectory, { recursive: true, force: true });
  await rmdir(scratchRoot).catch(() => {});
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("Could not choose a local smoke-test port");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
