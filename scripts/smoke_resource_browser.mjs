import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runtimeDirectory = await mkdtemp(resolve(process.env.TMPDIR || tmpdir(), "mcp-resource-browser-smoke-"));
const artifactDirectory = process.env.RESOURCE_BROWSER_ARTIFACT_DIR
  ? resolve(projectRoot, process.env.RESOURCE_BROWSER_ARTIFACT_DIR)
  : runtimeDirectory;
const fixtureDirectory = resolve(runtimeDirectory, "fixtures");
const screenshotDirectory = artifactDirectory;
const resourceLogPath = resolve(artifactDirectory, "protocol-calls.jsonl");
const appLogPath = resolve(runtimeDirectory, "app.log");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const resourceServerPath = resolve(fixtureDirectory, "resource-server.mjs");
const noResourceServerPath = resolve(fixtureDirectory, "no-resource-server.mjs");
const emptyResourceServerPath = resolve(fixtureDirectory, "empty-resource-server.mjs");
const resourceServerId = "resource-browser-smoke-fixture";
const noResourceServerId = "resource-browser-smoke-no-capability";
const emptyResourceServerId = "resource-browser-smoke-empty-list";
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
await writeFile(emptyResourceServerPath, emptyResourceFixtureSource(), "utf8");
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
    env: { RESOURCE_FIXTURE_LOG: resourceLogPath, RESOURCE_FIXTURE_NAME: id },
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
  await connectFixture("/api/playground/connect/add", profile(emptyResourceServerId, "Empty-list fixture", emptyResourceServerPath));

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
  await saveScreenshot(page, "resource-list.png");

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
  const binaryPreviewMessage = "此内容为二进制数据，暂不支持在线预览；可下载原始文件。";
  await page.locator("#resource-content .unsupported").getByText(binaryPreviewMessage, { exact: true }).waitFor();
  assert.equal(await page.locator("#resource-content .resource-document").count(), 0, "binary resource is not rendered as a text preview");
  assert.equal(await page.locator("#resource-status").textContent(), "资源已读取，但包含暂不支持预览的二进制内容；可下载原始文件。", "binary resource clearly reports that preview is unsupported");
  await saveScreenshot(page, "binary-no-preview.png");
  const [binaryDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.locator('a[data-resource-download="true"]').click(),
  ]);
  const binaryPath = resolve(runtimeDirectory, binaryDownload.suggestedFilename());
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

  const emptyListGroup = page.locator("#resource-list .server-group").filter({ hasText: "Empty-list fixture" });
  await emptyListGroup.getByText("服务器暂未提供可浏览的资源。", { exact: true }).waitFor();
  assert.equal(await emptyListGroup.locator(".resource-item").count(), 0, "declared resource capability with empty resources list has no entries");
  await emptyListGroup.scrollIntoViewIfNeeded();
  await saveScreenshot(page, "empty-list.png");

  const noCapabilityGroup = page.locator("#resource-list .server-group").filter({ hasText: "No-resource fixture" });
  await noCapabilityGroup.getByText("服务器未声明资源能力，无法列出或读取资源。", { exact: true }).waitFor();
  await noCapabilityGroup.getByText("该服务器的资源列表暂不可用。", { exact: true }).waitFor();
  assert.equal(await noCapabilityGroup.locator(".resource-item").count(), 0, "server without resource capability has no resource entries");
  await noCapabilityGroup.scrollIntoViewIfNeeded();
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
  const protocolRequest = (server, method, predicate = () => true) => protocolEntries.find((entry) => (
    entry.server === server && entry.direction === "client_to_server"
    && entry.message.method === method && predicate(entry.message)
  ));
  const protocolResponse = (requestEntry) => {
    assert.ok(requestEntry, "expected MCP request was recorded");
    const responses = protocolEntries.filter((entry) => (
      entry.server === requestEntry.server && entry.direction === "server_to_client"
      && entry.message.id === requestEntry.message.id
      && ("result" in entry.message || "error" in entry.message)
    ));
    assert.equal(responses.length, 1, `request ${requestEntry.message.method} has exactly one recorded JSON-RPC response`);
    return responses[0].message;
  };
  const primaryListRequest = protocolRequest(resourceServerId, "resources/list");
  assert.ok(primaryListRequest, "real MCP resources/list request is recorded");
  const primaryListResponse = protocolResponse(primaryListRequest);
  assert.deepEqual(primaryListResponse.result.resources.map((resource) => resource.uri).sort(), [
    "smoke://fixture/binary",
    "smoke://fixture/empty",
    "smoke://fixture/failure",
    "smoke://fixture/html",
    "smoke://fixture/json",
    "smoke://fixture/text",
  ], "MCP resources/list response records the resources shown in the browser");
  const emptyListRequest = protocolRequest(emptyResourceServerId, "resources/list");
  assert.ok(emptyListRequest, "empty-list MCP server receives a real resources/list request");
  assert.deepEqual(protocolResponse(emptyListRequest).result.resources, [], "MCP resources/list response records the empty list");

  const noCapabilityInitialization = protocolRequest(noResourceServerId, "initialize");
  assert.ok(noCapabilityInitialization, "unadvertised server completes a real MCP initialize handshake");
  assert.equal(protocolResponse(noCapabilityInitialization).result.capabilities.resources, undefined, "initialize response confirms resource capability was not declared");
  assert.equal(protocolRequest(noResourceServerId, "resources/list"), undefined, "server without resource capability is never sent resources/list");
  assert.equal(protocolRequest(noResourceServerId, "resources/read"), undefined, "server without resource capability is never sent resources/read");

  const recordedReads = new Map([
    ["smoke://fixture/text", "fixture text payload\n"],
    ["smoke://fixture/html", '<img src=x onerror="window.__resourcePayloadExecuted = true"><script>window.__resourcePayloadExecuted = true</script>'],
    ["smoke://fixture/json", JSON.stringify({ kind: "smoke-json", value: 42 })],
  ]);
  for (const [uri, expectedText] of recordedReads) {
    const response = protocolResponse(protocolRequest(resourceServerId, "resources/read", (message) => message.params?.uri === uri));
    assert.equal(response.result.contents[0].text, expectedText, `real MCP resources/read response is recorded for ${uri}`);
  }
  const binaryResponse = protocolResponse(protocolRequest(resourceServerId, "resources/read", (message) => message.params?.uri === "smoke://fixture/binary"));
  assert.equal(binaryResponse.result.contents[0].blob, Buffer.from([0, 1, 2, 3, 255]).toString("base64"), "MCP binary response is recorded without previewing it");
  const failureResponse = protocolResponse(protocolRequest(resourceServerId, "resources/read", (message) => message.params?.uri === "smoke://fixture/failure"));
  assert.equal(failureResponse.error.code, -32603, "failed resource read is recorded as the MCP internal error response");
  assert.match(failureResponse.error.message, /fixture read failure/, "MCP error response records the deliberate read failure");
  const emptyContentResponse = protocolResponse(protocolRequest(resourceServerId, "resources/read", (message) => message.params?.uri === "smoke://fixture/empty"));
  assert.deepEqual(emptyContentResponse.result.contents, [], "MCP resources/read response records the empty content result");

  console.log("Resource browser smoke passed: list and read UI, safe text rendering, empty list and content, missing capability, binary no-preview/download, and failed reads; raw MCP JSON-RPC requests and responses were verified.");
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
  return `import { appendFileSync } from "node:fs";
import { Server } from ${JSON.stringify(resourceSdkUrl)};
import { StdioServerTransport } from ${JSON.stringify(transportSdkUrl)};
import { ListResourcesRequestSchema, ListResourceTemplatesRequestSchema, ReadResourceRequestSchema } from ${JSON.stringify(typesSdkUrl)};

const logPath = process.env.RESOURCE_FIXTURE_LOG;
const recordProtocol = (direction, message) => appendFileSync(logPath, JSON.stringify({ server: process.env.RESOURCE_FIXTURE_NAME, direction, message }) + "\\n", "utf8");
const resources = [
  { uri: "smoke://fixture/text", name: "Text fixture", description: "Plain text response", mimeType: "text/plain" },
  { uri: "smoke://fixture/html", name: "HTML-like text fixture", description: "Untrusted text remains inert", mimeType: "text/html" },
  { uri: "smoke://fixture/json", name: "JSON fixture", description: "Formatted JSON response", mimeType: "application/json" },
  { uri: "smoke://fixture/binary", name: "Binary fixture", description: "Downloadable binary response", mimeType: "application/octet-stream" },
  { uri: "smoke://fixture/failure", name: "Failure fixture", description: "Read request returns an error", mimeType: "text/plain" },
  { uri: "smoke://fixture/empty", name: "Empty fixture", description: "Empty content response", mimeType: "text/plain" },
];
const server = new Server({ name: "resource-browser-smoke-fixture", version: "1.0.0" }, { capabilities: { resources: {} } });
server.setRequestHandler(ListResourcesRequestSchema, async (request) => {
  return { resources };
});
server.setRequestHandler(ListResourceTemplatesRequestSchema, async (request) => {
  return { resourceTemplates: [] };
});
server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const { uri } = request.params;
  if (uri === "smoke://fixture/text") return { contents: [{ uri, mimeType: "text/plain", text: "fixture text payload\\n" }] };
  if (uri === "smoke://fixture/html") return { contents: [{ uri, mimeType: "text/html", text: "<img src=x onerror=\\\"window.__resourcePayloadExecuted = true\\\"><script>window.__resourcePayloadExecuted = true</script>" }] };
  if (uri === "smoke://fixture/json") return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify({ kind: "smoke-json", value: 42 }) }] };
  if (uri === "smoke://fixture/binary") return { contents: [{ uri, mimeType: "application/octet-stream", blob: Buffer.from([0, 1, 2, 3, 255]).toString("base64") }] };
  if (uri === "smoke://fixture/failure") throw new Error("fixture read failure");
  if (uri === "smoke://fixture/empty") return { contents: [] };
  throw new Error("unknown fixture resource");
});
const transport = new StdioServerTransport();
transport.onmessage = (message) => recordProtocol("client_to_server", message);
const send = transport.send.bind(transport);
transport.send = (message) => { recordProtocol("server_to_client", message); return send(message); };
await server.connect(transport);
`;
}

function noResourceFixtureSource() {
  return `import { appendFileSync } from "node:fs";
import { Server } from ${JSON.stringify(resourceSdkUrl)};
import { StdioServerTransport } from ${JSON.stringify(transportSdkUrl)};

const server = new Server({ name: "no-resource-capability-fixture", version: "1.0.0" }, { capabilities: {} });
const transport = new StdioServerTransport();
const recordProtocol = (direction, message) => appendFileSync(process.env.RESOURCE_FIXTURE_LOG, JSON.stringify({ server: process.env.RESOURCE_FIXTURE_NAME, direction, message }) + "\\n", "utf8");
transport.onmessage = (message) => recordProtocol("client_to_server", message);
const send = transport.send.bind(transport);
transport.send = (message) => { recordProtocol("server_to_client", message); return send(message); };
await server.connect(transport);
`;
}

function emptyResourceFixtureSource() {
  return `import { appendFileSync } from "node:fs";
import { Server } from ${JSON.stringify(resourceSdkUrl)};
import { StdioServerTransport } from ${JSON.stringify(transportSdkUrl)};
import { ListResourcesRequestSchema, ListResourceTemplatesRequestSchema } from ${JSON.stringify(typesSdkUrl)};

const server = new Server({ name: "empty-resource-list-fixture", version: "1.0.0" }, { capabilities: { resources: {} } });
server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [] }));
server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({ resourceTemplates: [] }));
const transport = new StdioServerTransport();
const recordProtocol = (direction, message) => appendFileSync(process.env.RESOURCE_FIXTURE_LOG, JSON.stringify({ server: process.env.RESOURCE_FIXTURE_NAME, direction, message }) + "\\n", "utf8");
transport.onmessage = (message) => recordProtocol("client_to_server", message);
const send = transport.send.bind(transport);
transport.send = (message) => { recordProtocol("server_to_client", message); return send(message); };
await server.connect(transport);
`;
}
