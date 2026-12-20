import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appEntry = resolve(projectRoot, "src/server.ts");
const exampleServer = resolve(projectRoot, "examples/connection-playground-server.mjs");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
const workDirectory = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "mcp-tool-playground-smoke-"));
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");

let app;
let browser;
let serverId;
let appOutput = "";
const browserIssues = [];

try {
  const { chromium } = await import("playwright");
  app = spawn(process.execPath, ["--import", tsxLoader, appEntry], {
    cwd: workDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  app.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  app.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  await waitForApp();

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") browserIssues.push(`console.error: ${message.text()}`);
  });
  page.on("pageerror", (error) => browserIssues.push(`pageerror: ${error.message}`));
  page.on("response", (response) => {
    if (response.status() >= 500) browserIssues.push(`HTTP ${response.status()}: ${response.url()}`);
  });

  await page.goto(baseUrl);
  await page.locator("#profile-name").fill("MCP tool playground smoke");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(exampleServer);
  await page.locator("#profile-cwd").fill(projectRoot);
  const connectResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/playground/connect") && response.request().method() === "POST");
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  const connectResponse = await connectResponsePromise;
  assert.ok(connectResponse.ok(), `the local MCP server connection returned HTTP ${connectResponse.status()}`);
  const connection = await connectResponse.json();
  serverId = connection.state?.profileId;
  assert.ok(serverId, "the connected local MCP server has a session id");
  await page.waitForFunction(
    () => document.querySelector("#connection-label")?.textContent?.includes("已连接"),
    undefined,
    { timeout: 60_000 },
  );

  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator("#tool-catalog-search").fill("greet");
  const greetTool = page.locator(".tool-catalog-item").filter({ hasText: "greet" });
  await greetTool.locator(".tool-catalog-item-main").click();
  await page.locator("#tool-catalog-detail h3").getByText("greet", { exact: true }).waitFor();

  const nameField = page.locator('#tool-catalog-detail [data-field="name"]');
  const toneField = page.locator('#tool-catalog-detail [data-field="tone"]');
  const excitedField = page.locator('#tool-catalog-detail [data-field="excited"]');
  await nameField.fill("   ");
  const invalidCallPromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-catalog/${encodeURIComponent(serverId)}/greet/call`) && response.request().method() === "POST");
  await page.locator(".tool-catalog-run-actions button[type=submit]").click();
  const invalidResponse = await invalidCallPromise;
  assert.equal(invalidResponse.status(), 200, "the invalid argument is returned as an MCP tool result, not an HTTP error");
  const invalidCall = await invalidResponse.json();
  assert.equal(invalidCall.request.params.arguments.name, "   ");
  assert.equal(invalidCall.result.isError, true, "the MCP server rejects a whitespace-only name");
  const renderedError = page.locator(".tool-catalog-run-result [data-call-content]");
  await renderedError.getByText("The name argument is required.", { exact: true }).waitFor();
  await page.locator(".tool-catalog-run-result .output-label").getByText("工具返回错误", { exact: true }).waitFor();

  await nameField.fill("Ada");
  await toneField.selectOption("professional");
  await excitedField.check();
  const successfulCallPromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-catalog/${encodeURIComponent(serverId)}/greet/call`) && response.request().method() === "POST");
  await page.locator(".tool-catalog-run-actions button[type=submit]").click();
  const successfulResponse = await successfulCallPromise;
  assert.equal(successfulResponse.status(), 200, "the corrected tool call returns HTTP 200");
  const successfulCall = await successfulResponse.json();
  assert.deepEqual(successfulCall.request.params.arguments, { name: "Ada", tone: "professional", excited: true });
  assert.equal(successfulCall.result.isError, undefined, "the corrected call succeeds");
  assert.equal(successfulCall.result.structuredContent.greeting, "Good day, Ada!");
  await page.locator(".tool-catalog-run-result [data-call-content]").getByText("Good day, Ada!", { exact: true }).waitFor();

  assert.deepEqual(browserIssues, [], `the browser reported issues: ${browserIssues.join(" | ")}`);
  if (process.env.MCP_TOOL_TRYOUT_ARTIFACT_DIR) {
    const artifactDirectory = resolve(process.env.MCP_TOOL_TRYOUT_ARTIFACT_DIR);
    await mkdir(artifactDirectory, { recursive: true });
    await page.locator(".tool-catalog-run-result [data-call-content]").screenshot({ path: join(artifactDirectory, "tool-tryout.png") });
  }
  console.log("MCP tool playground E2E smoke passed: connected the local stdio server, rendered its whitespace-name tool error, retried with Ada, and verified the successful greeting with zero browser errors or HTTP 5xx responses.");
} finally {
  await browser?.close().catch(() => {});
  if (app && serverId) {
    await fetch(`${baseUrl}/api/playground/disconnect/${encodeURIComponent(serverId)}`, { method: "POST" }).catch(() => {});
  } else if (app) {
    await fetch(`${baseUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
  }
  await stopProcess(app);
  await rm(workDirectory, { recursive: true, force: true });
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (app.exitCode !== null || app.signalCode !== null) {
      throw new Error(`The MCP playground app exited early:\n${appOutput}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { }
    await delay(200);
  }
  throw new Error(`The MCP playground app did not become ready after 60 seconds:\n${appOutput}`);
}

async function stopProcess(child) {
  if (!child) return;
  signalProcessTree(child, "SIGTERM");
  if (child.exitCode === null && child.signalCode === null) {
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
  }
  signalProcessTree(child, "SIGKILL");
  if (child.exitCode === null && child.signalCode === null) {
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(1_000)]);
  }
}

function signalProcessTree(child, signal) {
  if (process.platform === "win32") {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (child.pid !== undefined) {
    try { process.kill(-child.pid, signal); } catch { }
  }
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
