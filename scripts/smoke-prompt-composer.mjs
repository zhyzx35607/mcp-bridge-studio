import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/prompt-composer/server.mjs");
const noPromptServer = resolve(projectRoot, "examples/connection-playground-server.mjs");
const promptServerCommand = process.env.PROMPT_COMPOSER_SERVER_COMMAND || process.execPath;
const promptServerArgs = process.env.PROMPT_COMPOSER_SERVER_ARGS === undefined
  ? [exampleServer]
  : parseServerArgs(process.env.PROMPT_COMPOSER_SERVER_ARGS);
const promptServerCwd = process.env.PROMPT_COMPOSER_SERVER_CWD || projectRoot;
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const scratchRoot = resolve(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "prompt-composer-smoke-"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".cache/playwright");
const { chromium } = await import("playwright");
const app = spawn(process.execPath, ["--import", "tsx", resolve(projectRoot, "src/server.ts")], {
  cwd: workDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
app.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
app.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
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
    if (app.exitCode !== null) throw new Error(`Node app exited early:\n${appOutput}`);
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
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => { window.__promptClipboard = text; } },
    });
  });
  const page = await context.newPage();
  await page.goto(baseUrl);
  await page.locator("#profile-name").fill("Prompt composer example");
  await page.locator("#profile-command").fill(promptServerCommand);
  await page.locator("#profile-args").fill(promptServerArgs.join("\n"));
  await page.locator("#profile-cwd").fill(promptServerCwd);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => document.querySelector("#discovery-label")?.textContent?.includes("discovered from Prompt composer example"), undefined, { timeout: 15_000 });

  await page.locator("#tab-prompts").click();
  const draftPrompt = page.locator(".tool-item").filter({ hasText: "draft_email" });
  await draftPrompt.waitFor({ state: "visible" });
  assert.match(await draftPrompt.innerText(), /3 (?:arguments|个参数)/, "the prompt catalog shows its argument count and description");
  await draftPrompt.click();
  await page.locator('input[name="recipient"]').fill("Ada");
  await page.locator('input[name="topic"]').fill("release notes");
  await page.locator('input[name="tone"]').fill("professional");

  const getResponse = page.waitForResponse((response) => response.url().endsWith("/api/prompts/draft_email/get") && response.request().method() === "POST");
  await page.locator(".prompt-form button[type=submit]").click();
  const response = await getResponse;
  assert.equal(response.status(), 200, "prompts/get succeeds through the active connection");
  const { result } = await response.json();
  assert.equal(await page.locator(".prompt-message").count(), 2, "both returned messages are rendered");
  assert.equal(await page.locator(".prompt-message h3").nth(0).textContent(), "user", "the user role is rendered");
  assert.equal(await page.locator(".prompt-message h3").nth(1).textContent(), "assistant", "the assistant role is rendered");
  assert.ok((await page.locator(".prompt-result").innerText()).includes("Draft a concise email to Ada about release notes. Use a professional tone."), "the rendered message contains the server's actual text");

  await page.locator(".prompt-result-actions button", { hasText: "Copy as text" }).click();
  const copied = await page.evaluate(() => window.__promptClipboard);
  assert.ok(copied.includes("USER\nDraft a concise email to Ada"), "copy-as-text includes message roles and returned prompt content");
  assert.ok(copied.includes("ASSISTANT\nSubject: release notes"), "copy-as-text includes the assistant message");

  const downloadEvent = page.waitForEvent("download");
  await page.locator(".prompt-result-actions button", { hasText: "Download JSON" }).click();
  const download = await downloadEvent;
  const jsonPath = resolve(workDirectory, download.suggestedFilename());
  await download.saveAs(jsonPath);
  assert.deepEqual(JSON.parse(await readFile(jsonPath, "utf8")), result, "the JSON download is the exact prompts/get result");

  await page.locator(".tool-item").filter({ hasText: "content_block_sample" }).click();
  await page.locator(".prompt-form button[type=submit]").click();
  await page.locator(".prompt-message .prompt-content-image").waitFor({ state: "visible" });
  await page.locator(".prompt-content-audio").waitFor({ state: "visible" });
  assert.ok(await page.locator(".prompt-content-text").filter({ hasText: "embedded reference note" }).count(), "embedded text resources are rendered");
  assert.ok(await page.locator(".prompt-resource-download").count(), "embedded binary resources are downloadable");
  assert.ok((await page.locator(".prompt-content-label").allTextContents()).some((text) => text.includes("Resource link")), "resource links are rendered");

  await page.locator("#profile-name").fill("Server without prompts");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(noPromptServer);
  await page.locator("#profile-cwd").fill(projectRoot);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => document.querySelector("#discovery-label")?.textContent?.includes("discovered from Server without prompts"), undefined, { timeout: 15_000 });
  await page.locator("#tab-prompts").click();
  const promptEmptyState = await page.locator(".catalog-empty").innerText();
  assert.ok(promptEmptyState.includes("does not publish prompts"), `connected servers without prompts get a useful explanation: ${promptEmptyState}`);

  await context.close();
  console.log("Prompt composer smoke passed: listed prompt metadata, filled arguments, rendered messages and content blocks, copied text, downloaded the returned JSON, and explained an empty prompt catalog.");
} finally {
  await browser?.close().catch(() => {});
  if (app.exitCode === null) {
    await fetch(`${baseUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
    signalProcessTree(app, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => app.once("exit", resolveExit)), delay(2000)]);
    signalProcessTree(app, "SIGKILL");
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

function parseServerArgs(value) {
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("PROMPT_COMPOSER_SERVER_ARGS must be a JSON array of strings");
  }
  if (!Array.isArray(parsed) || parsed.some((argument) => typeof argument !== "string")) {
    throw new Error("PROMPT_COMPOSER_SERVER_ARGS must be a JSON array of strings");
  }
  return parsed;
}
