import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createPortProbe } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scratchRoot = resolve(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "curl-command-export-smoke-"));
const appPort = await availablePort();
const fixturePort = await availablePort();
const baseUrl = `http://127.0.0.1:${appPort}`;
const fixtureUrl = `http://127.0.0.1:${fixturePort}/mcp`;
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
const { chromium } = await import("playwright");

const sessions = new Map();
const initializedSessionIds = [];
const sessionRequests = [];
const fixtureApp = express();
fixtureApp.use(express.json());
fixtureApp.all("/mcp", async (request, response, next) => {
  const sessionId = request.get("mcp-session-id");
  const method = request.body?.method;
  let session = sessionId ? sessions.get(sessionId) : undefined;
  if (method === "initialize" && !sessionId) {
    const server = new Server({ name: "curl-command-export-fixture", version: "1.0.0" }, { capabilities: { tools: {} } });
    let transport;
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => `smoke-${randomUUID()}`,
      enableJsonResponse: true,
      onsessioninitialized: (id) => {
        initializedSessionIds.push(id);
        sessions.set(id, { server, transport });
      },
      onsessionclosed: (id) => sessions.delete(id),
    });
    session = { server, transport };
    await server.connect(transport);
  }
  if (!session) {
    response.status(404).json({ error: "Unknown MCP session" });
    return;
  }
  if (sessionId) sessionRequests.push({ sessionId, method });

  const { server, transport } = session;
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [{
      name: "compose_greeting",
      description: "按姓名和风格生成问候语。",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "称呼对象" },
          style: { type: "string", enum: ["warm", "formal"], description: "问候风格" },
        },
        required: ["name", "style"],
      },
    }],
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const { name, style } = params.arguments ?? {};
    const greeting = style === "formal" ? `Good day, ${name}.` : `Hello, ${name}!`;
    return {
      content: [
        { type: "text", text: greeting },
        { type: "text", text: JSON.stringify({ apiKey: "mcp-text-secret-value", password: "mcp-text-password" }) },
      ],
      structuredContent: { greeting, name, style },
    };
  });
  try {
    await transport.handleRequest(request, response, request.body);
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
await listen(fixture, fixturePort);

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

function signalProcessTree(target, signal) {
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* The process group may have exited. */ }
  }
}

try {
  await waitForApp();
  browser = await chromium.launch({ headless: true, channel: "chromium" });
  const context = await browser.newContext();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseUrl });
  const page = await context.newPage();
  await page.goto(baseUrl);

  await page.locator("#profile-name").fill("HTTP 命令示例烟测");
  await page.locator("#profile-transport").selectOption("http");
  await page.locator("#profile-url").fill(fixtureUrl);
  const connectionResponsePromise = page.waitForResponse((response) => response.url() === `${baseUrl}/api/playground/connect` && response.request().method() === "POST");
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  const connectionResponse = await connectionResponsePromise;
  const connectionPayload = await connectionResponse.json();
  assert.ok(connectionResponse.ok(), `MCP connection returned HTTP ${connectionResponse.status()}: ${connectionPayload.error || "no server error detail"}`);
  assert.equal(connectionPayload.state?.connected, true, "the local Streamable HTTP MCP server connects successfully");
  await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent?.includes("已连接"), undefined, { timeout: 30_000 });

  await page.locator("button.tool-item").filter({ hasText: "compose_greeting" }).click();
  await page.locator("#field-name").fill("Mira");
  await page.locator("#field-style").selectOption("warm");
  const callResponsePromise = page.waitForResponse((response) => response.url() === `${baseUrl}/api/playground/tools/compose_greeting/call` && response.request().method() === "POST");
  await page.locator("#run-button").click();
  const callResponse = await callResponsePromise;
  const payload = await callResponse.json();
  assert.ok(callResponse.ok(), `MCP tool call returned HTTP ${callResponse.status()}: ${payload.error || "no server error detail"}`);
  assert.equal(payload.result?.structuredContent?.greeting, "Hello, Mira!", "the result came from the real local HTTP MCP tool");
  assert.deepEqual(payload.request?.params?.arguments, { name: "Mira", style: "warm" }, "the bridge reports the exact arguments sent to the tool");
  assert.ok(initializedSessionIds.length >= 1, "the connected MCP server creates a stateful HTTP session");
  assert.ok(sessionRequests.some(({ method }) => method === "notifications/initialized"), "the client completes MCP initialization on its session");
  assert.ok(sessionRequests.some(({ method }) => method === "tools/call"), "the real tool call uses the initialized session ID");

  const exported = payload.curlExport;
  assert.equal(typeof exported?.description, "string", "the successful call response includes a Chinese explanation");
  assert.equal(typeof exported?.command, "string", "the HTTP call response includes a runnable curl command");
  assert.match(exported.description, /工具：compose_greeting/);
  assert.match(exported.description, /连接方式：Streamable HTTP/);
  assert.match(exported.description, /实际参数：[\s\S]*"name": "Mira"[\s\S]*"style": "warm"/);
  assert.match(exported.description, /调用结果：[\s\S]*Hello, Mira!/);
  assert.match(exported.description, /<已隐藏>/, "JSON credentials inside MCP text results are redacted");
  assert.doesNotMatch(exported.description, /mcp-text-secret-value|mcp-text-password/, "the explanation never exposes text-embedded credentials");
  assert.match(exported.command, new RegExp(fixtureUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "the command targets the connected MCP endpoint");
  assert.match(exported.command, /"method":"tools\/call"/);
  assert.match(exported.command, /"name":"compose_greeting"/);
  assert.match(exported.command, /"arguments":\{"name":"Mira","style":"warm"\}/);

  await page.locator("#generate-curl-export").click();
  await page.locator("#curl-command-export").waitFor({ state: "visible" });
  assert.equal(await page.locator("#curl-export-description").textContent(), exported.description, "the result page shows the generated Chinese explanation");
  assert.equal(await page.locator("#curl-command-code").textContent(), exported.command, "the result page shows the generated curl command");
  await page.locator("#copy-curl-command").click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), exported.command, "the copy control copies the complete generated command");

  const sessionsBeforeReplay = initializedSessionIds.length;
  const requestsBeforeReplay = sessionRequests.length;
  const commandRun = await runCommand("bash", ["-c", exported.command]);
  assert.equal(commandRun.status, 0, `the generated curl command runs against the connected MCP endpoint: ${commandRun.stderr}`);
  assert.match(commandRun.stdout, /Hello, Mira!/, "the copied request example reproduces the tool result");
  assert.equal(initializedSessionIds.length, sessionsBeforeReplay + 1, "the copied request example initializes its own MCP session");
  const replayRequests = sessionRequests.slice(requestsBeforeReplay);
  assert.ok(replayRequests.some(({ method }) => method === "notifications/initialized"), "the copied request example completes MCP initialization");
  assert.ok(replayRequests.some(({ method }) => method === "tools/call"), "the copied request example calls the tool in its new session");
  assert.ok(replayRequests.every(({ sessionId }) => sessionId === initializedSessionIds.at(-1)), "the copied request example passes its returned session ID to subsequent requests");

  await browser.close();
  console.log("HTTP 命令示例浏览器烟测通过：连接真实本地 Streamable HTTP MCP 服务，执行工具调用，核对中文说明、实际参数、可运行 cURL 请求和剪贴板内容。");
} finally {
  await browser?.close().catch(() => {});
  if (app.exitCode === null) {
    signalProcessTree(app, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => app.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree(app, "SIGKILL");
  }
  await new Promise((resolveClose) => fixture.close(() => resolveClose()));
  await rm(workDirectory, { recursive: true, force: true });
  await rmdir(scratchRoot).catch(() => {});
}

async function waitForApp() {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    if (app.exitCode !== null) throw new Error(`Node app exited early:\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* The app is still starting. */ }
    await delay(200);
  }
  throw new Error(`Node app did not become ready:\n${appOutput}`);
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

async function runCommand(command, args) {
  const child = spawn(command, args, { env: { ...process.env, TMPDIR: workDirectory }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const timeout = setTimeout(() => child.kill("SIGTERM"), 15_000);
  try {
    const status = await new Promise((resolveExit, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolveExit(code));
    });
    return { status, stdout, stderr };
  } finally {
    clearTimeout(timeout);
  }
}
