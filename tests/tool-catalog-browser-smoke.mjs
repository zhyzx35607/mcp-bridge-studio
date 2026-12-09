import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const firstServer = resolve(projectRoot, "examples/connection-playground-server.mjs");
const secondServer = resolve(projectRoot, "examples/tool-recipes/server.mjs");
const fixtureDirectory = resolve(projectRoot, "examples/tool-recipes/notes");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const scratchRoot = resolve(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "tool-catalog-browser-smoke-"));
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
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* The process group may have exited. */ }
  }
}

try {
  await waitForApp();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto(baseUrl);

  await page.locator("#profile-name").fill("Playground example");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(firstServer);
  await page.locator("#profile-cwd").fill(projectRoot);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent?.includes("已连接"), undefined, { timeout: 60_000 });

  await page.locator("#saved-profile").selectOption("");
  await page.locator("#profile-name").fill("Tool recipes example");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(secondServer);
  await page.locator("#profile-cwd").fill(projectRoot);
  await page.locator("#save-profile").click();

  const profilesResponse = await fetch(`${baseUrl}/api/playground/profiles`);
  const profilesPayload = await profilesResponse.json();
  const secondProfile = profilesPayload.profiles.find((profile) => profile.name === "Tool recipes example");
  assert.ok(secondProfile, "the second example server profile is saved");

  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator("#tool-catalog-profile").selectOption(secondProfile.id);
  await page.locator("#tool-catalog-connect-button").click();
  await page.waitForFunction(() => document.querySelector(".tool-catalog-heading p")?.textContent?.includes("2 connected servers"), undefined, { timeout: 60_000 });

  const catalogResponse = await fetch(`${baseUrl}/api/tool-catalog`);
  const catalog = await catalogResponse.json();
  assert.ok(catalog.tools.some((tool) => tool.serverId === secondProfile.id && tool.name === "read_notes_directory"), "the catalog combines tools from both live sessions");
  assert.ok(catalog.tools.some((tool) => tool.name === "greet"), "the first live session remains connected");

  await page.locator("#tool-catalog-search").fill("read notes");
  const readTool = page.locator(".tool-catalog-item").filter({ hasText: "read_notes_directory" });
  await readTool.locator(".tool-catalog-item-main").click();
  await page.locator("#tool-catalog-detail h3").getByText("read_notes_directory", { exact: true }).waitFor();
  assert.match(await page.locator("#tool-catalog-detail").textContent(), /required/);
  assert.ok(await page.locator(".tool-catalog-example").count(), "the detail view provides practical argument examples");
  assert.match(await page.locator("#tool-catalog-ts-snippet").textContent(), /fetch\(/, "the detail view provides a TypeScript call snippet");
  assert.match(await page.locator("#tool-catalog-json-snippet").textContent(), /\"arguments\"/, "the detail view provides a JSON call snippet");
  assert.equal(await page.locator(".tool-catalog-snippet-card button").count(), 2, "both snippets have copy controls");
  await page.locator(".tool-catalog-detail-favorite").click();
  await page.locator('#tool-catalog-filters [data-filter="favorites"]').click();
  assert.equal(await page.locator(".tool-catalog-item").count(), 1, "favorites filter shows the favorited tool");
  await page.locator('#tool-catalog-filters [data-filter="all"]').click();

  await page.locator('#tool-catalog-detail [data-field="directory"]').fill(fixtureDirectory);
  const callResponsePromise = page.waitForResponse((response) => response.url().includes(`/api/tool-catalog/${encodeURIComponent(secondProfile.id)}/read_notes_directory/call`));
  await page.locator(".tool-catalog-run-actions button[type=submit]").click();
  const callResponse = await callResponsePromise;
  assert.ok(callResponse.ok(), `catalog tool call returned HTTP ${callResponse.status()}`);
  const call = await callResponse.json();
  assert.equal(call.result.structuredContent.notes.length, 2, "the second server returned real Markdown notes through the bridge");
  assert.match(call.result.structuredContent.notes[0].content, /本地笔记工作流/);
  await page.locator(".tool-catalog-run-result [data-call-content] .output-text").getByText("本地笔记工作流").waitFor();

  await page.locator('#tool-catalog-filters [data-filter="recent"]').click();
  assert.equal(await page.locator(".tool-catalog-item").count(), 1, "the just-run tool appears in Recent");
  await page.locator('#tool-catalog-filters [data-filter="all"]').click();
  await page.locator("#tool-catalog-search").fill("greeting");
  const greetTool = page.locator(".tool-catalog-item").filter({ hasText: "Playground example" });
  await greetTool.locator(".tool-catalog-item-main").click();
  assert.equal(await page.locator('#tool-catalog-detail [data-field="name"]').count(), 1, "the detail view shows the required name input");
  assert.equal(await page.locator("#tool-catalog-detail .optional").count(), 2, "the detail view explains optional inputs");
  await page.locator(".tool-catalog-run-actions button[type=button]").click();
  await page.locator("#tool-view").waitFor({ state: "visible" });
  await page.locator("#selected-name").getByText("greet", { exact: true }).waitFor();
  await page.locator("#field-name").fill("Ada");
  const explorerCallPromise = page.waitForResponse((response) => response.url().includes("/api/playground/tools/greet/call"));
  await page.locator("#run-button").click();
  const explorerCall = await explorerCallPromise;
  assert.ok(explorerCall.ok(), `Explorer call returned HTTP ${explorerCall.status()}`);
  assert.equal((await explorerCall.json()).result.structuredContent.greeting, "Hello, Ada.", "Open in Explorer hands the selected tool to the existing execution flow");

  await browser.close();
  console.log("Tool catalog browser smoke passed: connected two example MCP servers, searched across both, inspected schema/examples/snippets, favorited and recalled a tool, called the second server through the real bridge, and launched another tool through Explorer.");
} finally {
  await browser?.close().catch(() => {});
  if (child.exitCode === null) {
    signalProcessTree(child, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree(child, "SIGKILL");
  }
  await rm(workDirectory, { recursive: true, force: true });
  await rmdir(scratchRoot).catch(() => {});
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Node app exited early:\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* The app is still starting. */ }
    await delay(200);
  }
  throw new Error(`Node app did not become ready:\n${appOutput}`);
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
