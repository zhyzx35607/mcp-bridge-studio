import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const artifactDirectory = await mkdtemp(resolve(process.env.TMPDIR || tmpdir(), "mcp-resource-browser-smoke-"));
const fixtureDirectory = resolve(artifactDirectory, "fixtures");
const screenshotDirectory = resolve(artifactDirectory, "screenshots");
const resourceLogPath = resolve(artifactDirectory, "resource-fixture-protocol.jsonl");
const appLogPath = resolve(artifactDirectory, "app.log");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const resourceServerPath = resolve(fixtureDirectory, "resource-server.mjs");
const noResourceServerPath = resolve(fixtureDirectory, "no-resource-server.mjs");
const resourceServerId = "resource-browser-smoke-fixture";
const noResourceServerId = "resource-browser-smoke-no-capability";
const resourceSdkUrl = import.meta.resolve("@modelcontextprotocol/sdk/server/index.js");
const transportSdkUrl = import.meta.resolve("@modelcontextprotocol/sdk/server/stdio.js");
const typesSdkUrl = import.meta.resolve("@modelcontextprotocol/sdk/types.js");
const tsxLoader = createRequire(import.meta.url).resolve("tsx");
let child;
let browser;
let appOutput = "";
let startupError;

await mkdir(fixtureDirectory, { recursive: true });
await mkdir(screenshotDirectory, { recursive: true });
await writeFile(resourceServerPath, resourceFixtureSource(), "utf8");
await writeFile(noResourceServerPath, noResourceFixtureSource(), "utf8");
await writeFile(resourceLogPath, "", "utf8");

function signalProcessTree(target, signal) {
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch {}
  }
}

async function request(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${path} returned HTTP ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

async function waitForApp() {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (startupError) throw startupError;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Application exited before becoming ready:\n${appOutput}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch {}
    await delay(200);
  }
  throw new Error(`Application did not become ready:\n${appOutput}`);
}

async function connectFixture(endpoint, profile) {
  const payload = await request(endpoint, { profile });
  assert.ok(payload.state, `${profile.name} connection returned state`);
  const sessions = await request("/api/playground/sessions");
  assert.ok(sessions.sessions?.some((session) => session.id === profile.id), `${profile.name} remains connected`);
}

function profile(id, name, serverPath) {
  return {
    id,
    name,
    transport: "stdio",
    command: process.execPath,
    args: [serverPath],
    cwd: projectRoot,
    env: { RESOURCE_FIXTURE_LOG: resourceLogPath },
  };
}

try {
  const { chromium } = await import("playwright");
  child = spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts"), "--port", String(port)], {
    cwd: artifactDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.once("error", (error) => { startupError = error; });
  child.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  await waitForApp();

  await connectFixture("/api/playground/connect", profile(resourceServerId, "Resource fixture", resourceServerPath));
  await connectFixture("/api/playground/connect/add", profile(noResourceServerId, "No-resource fixture", noResourceServerPath));

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  const consoleErrors = [];
  const failedResourceDiagnostics = [];
  const serverErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (message.text().startsWith("Failed to load resource:")) failedResourceDiagnostics.push(message.text());
    else consoleErrors.push(message.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 500) serverErrors.push({ status: response.status(), url: response.url() });
  });
  await page.goto(`${baseUrl}/resource-browser/`, { waitUntil: "domcontentloaded" });
  await page.locator("#resource-list .resource-item").first().waitFor({ state: "visible", timeout: 15_000 });

  const textItem = page.locator('.resource-item[data-resource-uri="smoke://fixture/text"]');
  await textItem.getByText("text/plain", { exact: false }).waitFor();
  await textItem.click();
  await page.locator("#resource-content .resource-document").getByText("fixture text payload", { exact: false }).waitFor();
  assert.match(await page.locator("#resource-content .resource-document").innerText(), /fixture text payload/);
  assert.equal(await page.locator("#resource-uri").innerText(), "smoke://fixture/text");
  assert.equal(await page.locator("#resource-mime-type").innerText(), "MIME 类型：text/plain");
  await saveScreenshot(page, "text-resource.png");

  await page.locator('.resource-item[data-resource-uri="smoke://fixture/html"]').click();
  const htmlContent = page.locator("#resource-content .resource-document");
  await htmlContent.getByText("window.__resourcePayloadExecuted", { exact: false }).waitFor();
  assert.match(await htmlContent.innerText(), /<script>/);
  assert.equal(await page.locator("#resource-content script, #resource-content img").count(), 0);
  assert.equal(await page.evaluate(() => window.__resourcePayloadExecuted), undefined);
  await saveScreenshot(page, "safe-text-resource.png");

  await page.locator('.resource-item[data-resource-uri="smoke://fixture/json"]').click();
  const jsonContent = page.locator("#resource-content .resource-document");
  await jsonContent.getByText('"kind"', { exact: false }).waitFor();
  assert.deepEqual(JSON.parse(await jsonContent.innerText()), { kind: "smoke-json", value: 42 });
  await saveScreenshot(page, "json-resource.png");

  await page.locator('.resource-item[data-resource-uri="smoke://fixture/binary"]').click();
  await page.locator("#resource-status").getByText(/二进制|下载/, { exact: false }).waitFor();
  const [binaryDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.locator('a[data-resource-download="true"]').click(),
  ]);
  const binaryPath = resolve(artifactDirectory, binaryDownload.suggestedFilename());
  await binaryDownload.saveAs(binaryPath);
  assert.deepEqual([...await readFile(binaryPath)], [0, 1, 2, 3, 255]);
  await saveScreenshot(page, "binary-resource.png");

  await page.locator('.resource-item[data-resource-uri="smoke://fixture/failure"]').click();
  await page.locator("#resource-status").getByText(/资源读取失败/, { exact: false }).waitFor();
  await saveScreenshot(page, "read-failure.png");

  await page.locator('.resource-item[data-resource-uri="smoke://fixture/empty"]').click();
  await page.locator("#resource-status").getByText("资源内容为空：服务器未返回内容。", { exact: true }).waitFor();
  await page.locator("#resource-content").getByText("服务器未返回资源内容。", { exact: true }).waitFor();
  await saveScreenshot(page, "empty-resource.png");

  await page.getByText("服务器未声明资源能力，无法列出或读取资源。", { exact: true }).waitFor();
  await page.getByText("该服务器的资源列表暂不可用。", { exact: true }).waitFor();
  assert.deepEqual(pageErrors, [], `Browser page errors: ${pageErrors.join("; ")}`);
  assert.deepEqual(consoleErrors, [], `Browser JavaScript console errors: ${consoleErrors.join("; ")}`);
  assert.equal(failedResourceDiagnostics.length, 1, "only the deliberate failed MCP read should produce a browser resource diagnostic");
  assert.deepEqual(serverErrors, [{
    status: 502,
    url: `${baseUrl}/api/resource-browser/read`,
  }], "the only HTTP 5xx is the expected response for the fixture's deliberate read failure");
  await saveScreenshot(page, "no-resource-capability.png");

  const protocolEntries = (await readFile(resourceLogPath, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.ok(protocolEntries.some((entry) => entry.method === "resources/list"), "fixture logged an actual resources/list request");
  const readUris = new Set(protocolEntries
    .filter((entry) => entry.method === "resources/read")
    .map((entry) => entry.params?.uri));
  for (const uri of [
    "smoke://fixture/text",
    "smoke://fixture/html",
    "smoke://fixture/json",
    "smoke://fixture/binary",
    "smoke://fixture/failure",
    "smoke://fixture/empty",
  ]) {
    assert.ok(readUris.has(uri), `fixture logged an actual resources/read request for ${uri}`);
  }

  console.log("Resource browser smoke passed: text, safe HTML-like text, JSON, binary, empty content, and missing resource capability; the deliberate read failure returned its expected 502 with a Chinese UI message and no JavaScript or page errors.");
} finally {
  await browser?.close().catch(() => {});
  if (child && child.exitCode === null && child.signalCode === null) {
    signalProcessTree(child, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree(child, "SIGKILL");
  }
  await writeFile(appLogPath, appOutput, "utf8");
  console.log(`Artifacts retained at: ${artifactDirectory}`);
  console.log(`Protocol log: ${resourceLogPath}`);
  console.log(`Screenshots: ${screenshotDirectory}`);
  console.log(`Application log: ${appLogPath}`);
}

async function saveScreenshot(page, name) {
  await page.screenshot({ path: resolve(screenshotDirectory, name), fullPage: true });
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("Unable to allocate a local port");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}

function resourceFixtureSource() {
  return `import { appendFile } from "node:fs/promises";
import { Server } from ${JSON.stringify(resourceSdkUrl)};
import { StdioServerTransport } from ${JSON.stringify(transportSdkUrl)};
import { ListResourcesRequestSchema, ListResourceTemplatesRequestSchema, ReadResourceRequestSchema } from ${JSON.stringify(typesSdkUrl)};

const logPath = process.env.RESOURCE_FIXTURE_LOG;
const resources = [
  { uri: "smoke://fixture/text", name: "Text fixture", description: "Plain text response", mimeType: "text/plain" },
  { uri: "smoke://fixture/html", name: "HTML-like text fixture", description: "Untrusted text remains inert", mimeType: "text/html" },
  { uri: "smoke://fixture/json", name: "JSON fixture", description: "Formatted JSON response", mimeType: "application/json" },
  { uri: "smoke://fixture/binary", name: "Binary fixture", description: "Downloadable binary response", mimeType: "application/octet-stream" },
  { uri: "smoke://fixture/failure", name: "Failure fixture", description: "Read request returns an error", mimeType: "text/plain" },
  { uri: "smoke://fixture/empty", name: "Empty fixture", description: "Empty content response", mimeType: "text/plain" },
];
const server = new Server({ name: "resource-browser-smoke-fixture", version: "1.0.0" }, { capabilities: { resources: {} } });
const logRequest = (method, params) => appendFile(logPath, JSON.stringify({ method, params }) + "\\n", "utf8");
server.setRequestHandler(ListResourcesRequestSchema, async (request) => {
  await logRequest("resources/list", request.params ?? {});
  return { resources };
});
server.setRequestHandler(ListResourceTemplatesRequestSchema, async (request) => {
  await logRequest("resources/templates/list", request.params ?? {});
  return { resourceTemplates: [] };
});
server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const { uri } = request.params;
  await logRequest("resources/read", request.params);
  if (uri === "smoke://fixture/text") return { contents: [{ uri, mimeType: "text/plain", text: "fixture text payload\\n" }] };
  if (uri === "smoke://fixture/html") return { contents: [{ uri, mimeType: "text/html", text: "<img src=x onerror=\\\"window.__resourcePayloadExecuted = true\\\"><script>window.__resourcePayloadExecuted = true</script>" }] };
  if (uri === "smoke://fixture/json") return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify({ kind: "smoke-json", value: 42 }) }] };
  if (uri === "smoke://fixture/binary") return { contents: [{ uri, mimeType: "application/octet-stream", blob: Buffer.from([0, 1, 2, 3, 255]).toString("base64") }] };
  if (uri === "smoke://fixture/failure") throw new Error("fixture read failure");
  if (uri === "smoke://fixture/empty") return { contents: [] };
  throw new Error("unknown fixture resource");
});
await server.connect(new StdioServerTransport());
`;
}

function noResourceFixtureSource() {
  return `import { Server } from ${JSON.stringify(resourceSdkUrl)};
import { StdioServerTransport } from ${JSON.stringify(transportSdkUrl)};

const server = new Server({ name: "no-resource-capability-fixture", version: "1.0.0" }, { capabilities: {} });
await server.connect(new StdioServerTransport());
`;
}
