import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appEntry = resolve(projectRoot, "src/server.ts");
const exampleServer = resolve(projectRoot, "examples/connection-playground-server.mjs");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
const workDirectory = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "mcp-tool-call-example-smoke-"));
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");

const argumentsObject = { name: "Mira", tone: "professional", excited: true };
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
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseUrl });

  await page.goto(baseUrl);
  await page.locator("#profile-name").fill("MCP tool call example smoke");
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
  assert.equal(await nameField.evaluate((input) => input.required), true, "the name input is marked required");
  assert.equal(
    (await nameField.locator("xpath=ancestor::label[1]").locator(".tool-catalog-example-value").textContent()).trim(),
    "示例：Ada",
    "the name input displays the schema example",
  );
  assert.equal(await toneField.inputValue(), "friendly", "the tone input uses its schema default");
  assert.equal(await excitedField.isChecked(), false, "the excited input uses its schema default");

  const sdkPreview = page.locator("#tool-catalog-detail .tool-catalog-sdk-preview");
  await sdkPreview.waitFor({ state: "visible" });
  assert.match(await sdkPreview.locator(".tool-catalog-sdk-connection").textContent(), /stdio/i);
  await assertSdkSnippet(page, "python", /session\.call_tool\("greet", arguments=\{"name": "Ada", "tone": "friendly", "excited": False\}\)/, "the initial Python SDK example uses the schema example and defaults");
  await assertSdkSnippet(page, "typescript", /client\.callTool\(\{ name: "greet", arguments: \{[\s\S]*"name": "Ada",[\s\S]*"tone": "friendly",[\s\S]*"excited": false[\s\S]*\} \}\);/, "the initial TypeScript SDK example uses the schema example and defaults");

  await nameField.fill(argumentsObject.name);
  await toneField.selectOption(argumentsObject.tone);
  await excitedField.check();

  await assertSdkSnippet(page, "python", /session\.call_tool\("greet", arguments=\{"name": "Mira", "tone": "professional", "excited": True\}\)/, "the Python SDK example updates from the edited form");
  await assertSdkSnippet(page, "typescript", /client\.callTool\(\{ name: "greet", arguments: \{[\s\S]*"name": "Mira",[\s\S]*"tone": "professional",[\s\S]*"excited": true[\s\S]*\} \}\);/, "the TypeScript SDK example updates from the edited form");

  const jsonPreview = page.locator("#tool-catalog-json-snippet");
  const expectedPreview = {
    method: "POST",
    path: `/api/tool-catalog/${encodeURIComponent(serverId)}/greet/call`,
    body: { arguments: argumentsObject },
  };
  assert.deepEqual(JSON.parse(await jsonPreview.textContent()), expectedPreview, "the pre-call JSON preview reflects the current arguments");

  const successfulCallPromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-catalog/${encodeURIComponent(serverId)}/greet/call`) && response.request().method() === "POST");
  await page.locator(".tool-catalog-run-actions button[type=submit]").click();
  const successfulResponse = await successfulCallPromise;
  assert.equal(successfulResponse.status(), 200, "the tool call returns HTTP 200");
  const successfulCall = await successfulResponse.json();
  assert.deepEqual(successfulCall.request.params.arguments, argumentsObject);
  assert.equal(successfulCall.result.isError, undefined, "the tool call succeeds");
  assert.equal(successfulCall.result.structuredContent.greeting, "Good day, Mira!");
  await page.locator(".tool-catalog-run-result [data-call-content]").getByText("Good day, Mira!", { exact: true }).waitFor();

  assert.deepEqual(browserIssues, [], `the browser reported issues: ${browserIssues.join(" | ")}`);
  console.log("MCP tool call example E2E smoke passed: verified the greet schema, generated and copied pre-call Python and TypeScript SDK examples, checked the HTTP preview, and called the local stdio server without browser errors or HTTP 5xx responses.");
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
      throw new Error(`The MCP tool call example app exited early:\n${appOutput}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { }
    await delay(200);
  }
  throw new Error(`The MCP tool call example app did not become ready after 60 seconds:\n${appOutput}`);
}

async function assertSdkSnippet(page, language, expectedPattern, message) {
  const preview = page.locator("#tool-catalog-detail .tool-catalog-sdk-preview");
  const languageControl = preview.locator("[data-sdk-snippet-language]");
  const code = preview.locator(".tool-catalog-sdk-code");
  await languageControl.selectOption(language);
  await page.waitForFunction((selectedLanguage) => {
    const selected = document.querySelector("#tool-catalog-detail [data-sdk-snippet-language]")?.value;
    const snippet = document.querySelector("#tool-catalog-detail .tool-catalog-sdk-code")?.textContent ?? "";
    return selected === selectedLanguage && (selectedLanguage === "python" ? snippet.includes("session.call_tool") : snippet.includes("client.callTool"));
  }, language, { timeout: 15_000 });
  const snippet = await code.textContent();
  assert.match(snippet, expectedPattern, message);
  const copyButton = preview.getByRole("button", { name: "复制示例", exact: true });
  assert.equal(await copyButton.isDisabled(), false, `${language} SDK example is available to copy`);
  const copied = preview.getByRole("button", { name: "已复制", exact: true }).waitFor();
  await copyButton.click();
  await copied;
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), snippet, `${language} SDK copy preserves the complete example`);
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
