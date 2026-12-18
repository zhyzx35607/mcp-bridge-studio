import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createPortProbe } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { setTimeout as delay } from "node:timers/promises";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const artifactRoot = resolve(projectRoot, ".tmp", "smoke-copy-node-tool-call");
await mkdir(artifactRoot, { recursive: true });
const runId = `${new Date().toISOString().replaceAll(":", "-")}-${randomUUID().slice(0, 8)}`;
const artifactDirectory = resolve(artifactRoot, runId);
await mkdir(artifactDirectory, { recursive: true });
const workDirectory = await mkdtemp(resolve(projectRoot, ".tmp", "copy-node-tool-call-work-"));
const appPort = await availablePort();
const fixturePort = await availablePort();
const baseUrl = `http://127.0.0.1:${appPort}`;
const fixtureUrl = `http://127.0.0.1:${fixturePort}/mcp`;
const authEnvironmentVariable = "MCP_HEADER_AUTHORIZATION";
const temporaryToken = `smoke-${randomUUID()}`;
const authorizationHeader = `Bearer ${temporaryToken}`;
const nestedArguments = {
  request: {
    user: { displayName: "林雪 🌨️", locale: "zh-CN" },
    tasks: [
      { id: "工单-42", labels: ["待处理", "🧪"], metadata: { source: "浏览器", priority: 2 } },
      { id: "工单-43", labels: ["完成"], metadata: { source: "手动", priority: 1 } },
    ],
    note: "请检查嵌套参数是否完整传递。",
  },
};
const fixtureRequests = [];
const toolCalls = [];
const sessions = new Map();
const logs = [];
const safeLog = (message) => logs.push(sanitize(message));
const logPath = resolve(artifactDirectory, "sanitized.log");
const examplePath = resolve(artifactDirectory, "copied-node-example.mjs");
const screenshotPath = resolve(artifactDirectory, "tool-call-example.png");
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");

const fixtureApp = express();
fixtureApp.use(express.json());
fixtureApp.all("/mcp", async (request, response, next) => {
  const method = request.body?.method;
  if (request.get("authorization") !== `Bearer ${temporaryToken}`) {
    safeLog(`Fixture rejected an unauthenticated ${String(method)} request.`);
    response.status(401).json({ error: "Unauthorized" });
    return;
  }
  fixtureRequests.push(method);

  const sessionId = request.get("mcp-session-id");
  let session = sessionId ? sessions.get(sessionId) : undefined;
  if (method === "initialize" && !sessionId) {
    const server = new Server({ name: "copy-node-tool-call-fixture", version: "1.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [{
        name: "inspect_nested_request",
        description: "确认嵌套对象、数组和中文内容原样传递。",
        inputSchema: {
          type: "object",
          properties: { request: { type: "object", description: "嵌套请求 JSON" } },
          required: ["request"],
        },
      }],
    }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      const args = structuredClone(params.arguments ?? {});
      toolCalls.push(args);
      return {
        content: [{ type: "text", text: "嵌套请求已收到。" }],
        structuredContent: { accepted: true, request: args.request },
      };
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => `smoke-${randomUUID()}`,
      enableJsonResponse: true,
      onsessioninitialized: (id) => sessions.set(id, { server, transport }),
      onsessionclosed: (id) => sessions.delete(id),
    });
    session = { server, transport };
    await server.connect(transport);
  }
  if (!session) {
    response.status(404).json({ error: "Unknown MCP session" });
    return;
  }
  try {
    await session.transport.handleRequest(request, response, request.body);
  } catch (error) {
    next(error);
  }
});

const fixture = createHttpServer(fixtureApp);
fixture.once("close", () => {
  for (const { server, transport } of sessions.values()) {
    void transport.close();
    void server.close();
  }
});

const app = spawn(process.execPath, ["--import", "tsx", resolve(projectRoot, "src/server.ts")], {
  cwd: workDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(appPort) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
app.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
app.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
let browser;
let page;
let failed = false;

try {
  await listen(fixture, fixturePort);
  await waitForApp();
  const { chromium } = await import("playwright");
  browser = await chromium.launch({ headless: true, channel: "chromium" });
  const context = await browser.newContext();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseUrl });
  page = await context.newPage();
  await page.goto(baseUrl);

  await page.route(`${baseUrl}/api/playground/connect`, async (route) => {
    const payload = route.request().postDataJSON();
    payload.profile.headers = { ...(payload.profile.headers ?? {}), Authorization: authorizationHeader };
    await route.continue({ postData: JSON.stringify(payload) });
  });
  await page.locator("#profile-name").fill("Node.js 工具调用复制烟测");
  await page.locator("#profile-transport").selectOption("http");
  await page.locator("#profile-url").fill(fixtureUrl);
  const connectResponsePromise = page.waitForResponse((response) =>
    response.url() === `${baseUrl}/api/playground/connect` && response.request().method() === "POST");
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  const connectResponse = await connectResponsePromise;
  const connection = await connectResponse.json();
  assert.ok(connectResponse.ok(), `MCP connection returned HTTP ${connectResponse.status()}: ${connection.error || "no server error detail"}`);
  assert.equal(connection.state?.connected, true, "the local authenticated Streamable HTTP MCP service connects");
  await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent?.includes("已连接"), undefined, { timeout: 30_000 });

  await page.locator("button.tool-item").filter({ hasText: "inspect_nested_request" }).click();
  await page.locator("#field-request").fill(JSON.stringify(nestedArguments.request, null, 2));
  const callResponsePromise = page.waitForResponse((response) =>
    response.url().includes("/api/playground/tools/inspect_nested_request/call") && response.request().method() === "POST");
  await page.locator("#run-button").click();
  const callResponse = await callResponsePromise;
  const callPayload = await callResponse.json();
  assert.ok(callResponse.ok(), `MCP tool call returned HTTP ${callResponse.status()}: ${callPayload.error || "no server error detail"}`);
  assert.deepEqual(callPayload.request?.params?.arguments, nestedArguments, "the browser call sends the complete nested Chinese arguments");
  assert.deepEqual(toolCalls.at(-1), nestedArguments, "the local MCP server receives the exact browser arguments");

  await page.locator("#tool-snippet-export").waitFor({ state: "visible" });
  await page.locator("#snippet-language-nodejs").click();
  const nodeExample = await page.locator("#tool-snippet-code").textContent();
  assert.equal(typeof nodeExample, "string");
  assert.match(nodeExample, /StreamableHTTPClientTransport/);
  assert.match(nodeExample, /MCP_HEADER_AUTHORIZATION/);
  assert.match(nodeExample, /"displayName": "林雪 🌨️"/);
  assert.match(nodeExample, /"id": "工单-42"/);
  assert.doesNotMatch(nodeExample, new RegExp(escapeRegExp(temporaryToken)), "the copied source does not contain the temporary Bearer token");
  await page.locator("#copy-tool-snippet").click();
  const copiedExample = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(copiedExample, nodeExample, "the copy button copies the exact visible Node.js example");
  assert.doesNotMatch(copiedExample, new RegExp(escapeRegExp(temporaryToken)));
  await writeFile(examplePath, copiedExample, { encoding: "utf8", mode: 0o600 });
  await page.locator("#tool-snippet-export").screenshot({ path: screenshotPath });

  const requestsBeforeMissingEnv = fixtureRequests.length;
  const callsBeforeMissingEnv = toolCalls.length;
  const missingEnvResult = await runNodeExample(undefined);
  assert.notEqual(missingEnvResult.status, 0, "the copied example fails when its required auth environment variable is absent");
  assert.match(missingEnvResult.stderr, new RegExp(`Missing required environment variable: ${authEnvironmentVariable}`));
  assert.equal(fixtureRequests.length, requestsBeforeMissingEnv, "missing credentials fail before making any MCP HTTP request");
  assert.equal(toolCalls.length, callsBeforeMissingEnv, "missing credentials do not call the MCP tool");
  safeLog(`Missing-environment check exited ${missingEnvResult.status}; no MCP request or tool call occurred.`);
  safeLog(`Missing-environment stderr: ${missingEnvResult.stderr.trim()}`);

  const callsBeforeValidEnv = toolCalls.length;
  const requestsBeforeValidEnv = fixtureRequests.length;
  const validEnvResult = await runNodeExample(authorizationHeader);
  assert.equal(validEnvResult.status, 0, `copied Node.js example succeeds with ${authEnvironmentVariable}: ${validEnvResult.stderr}`);
  assert.equal(toolCalls.length, callsBeforeValidEnv + 1, "the copied example makes exactly one real MCP tool call");
  assert.deepEqual(toolCalls.at(-1), nestedArguments, "the copied example transmits the original nested tool arguments");
  assert.ok(fixtureRequests.length > requestsBeforeValidEnv, "the copied example performs MCP HTTP requests");
  assert.match(validEnvResult.stdout, /林雪 🌨️/);
  assert.match(validEnvResult.stdout, /工单-42/);
  safeLog(`Authenticated copied example exited ${validEnvResult.status} and called inspect_nested_request once.`);
  safeLog(`Authenticated example stdout: ${validEnvResult.stdout.trim()}`);
  safeLog(`Fixture observed methods: ${fixtureRequests.map(String).join(", ")}`);
  safeLog(`Application output: ${appOutput.trim() || "(empty)"}`);

  const artifactLogs = logs.join("\n") + "\n";
  assert.doesNotMatch(artifactLogs, new RegExp(escapeRegExp(temporaryToken)), "persisted logs do not contain the temporary auth token");
  await writeFile(logPath, artifactLogs, { encoding: "utf8", mode: 0o600 });
  safeLog(`PASS: Node.js tool-call copy smoke completed. Artifacts: ${artifactDirectory}`);
  console.log(`Node.js tool-call copy smoke passed. Artifacts: ${artifactDirectory}`);
} catch (error) {
  failed = true;
  safeLog(`FAIL: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  safeLog(`Application output: ${appOutput.trim() || "(empty)"}`);
  throw error;
} finally {
  await browser?.close().catch(() => {});
  if (app.exitCode === null && app.signalCode === null) {
    try {
      await fetch(`${baseUrl}/api/playground/disconnect`, { method: "POST" });
    } catch { }
  }
  await stopProcess(app);
  await new Promise((resolveClose) => fixture.close(() => resolveClose()));
  await rm(workDirectory, { recursive: true, force: true });
  if (failed || !logs.some((line) => line.includes("PASS:"))) {
    const artifactLogs = logs.join("\n") + "\n";
    await writeFile(logPath, sanitize(artifactLogs), { encoding: "utf8", mode: 0o600 });
  }
}

async function runNodeExample(token) {
  const env = { ...process.env, TMPDIR: workDirectory };
  delete env[authEnvironmentVariable];
  if (token !== undefined) env[authEnvironmentVariable] = token;
  const child = spawn(process.execPath, [examplePath], {
    cwd: workDirectory,
    env,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const timeout = setTimeout(() => signalProcessTree(child, "SIGTERM"), 15_000);
  try {
    const status = await new Promise((resolveExit, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolveExit(code));
    });
    return { status, stdout, stderr };
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null && child.signalCode === null) signalProcessTree(child, "SIGKILL");
  }
}

async function waitForApp() {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    if (app.exitCode !== null || app.signalCode !== null) {
      throw new Error(`The app exited before becoming ready:\n${sanitize(appOutput)}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { }
    await delay(200);
  }
  throw new Error(`The app did not become ready after 120 seconds:\n${sanitize(appOutput)}`);
}

async function stopProcess(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  signalProcessTree(child, "SIGTERM");
  await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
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

function sanitize(value) {
  return String(value)
    .replaceAll(temporaryToken, "<redacted-token>")
    .replace(/Bearer\s+[^\s"'`,;]+/gi, "Bearer <redacted>");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function availablePort() {
  const probe = createPortProbe();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("Could not choose a local smoke-test port");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}

async function listen(server, port) {
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolveListen);
  });
}
