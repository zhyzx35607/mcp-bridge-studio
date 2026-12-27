import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appEntry = resolve(projectRoot, "dist/server.js");
const fixtureEntry = resolve(projectRoot, "examples/live-tool-runner-server.mjs");
const serverId = "mcp-catalog-recovery-smoke";
const workDirectory = await mkdtemp(resolve(process.env.TMPDIR ?? tmpdir(), "mcp-catalog-recovery-smoke-"));

let app;
let fixture;
let appUrl;
let fixtureUrl;
let connected = false;

function startNode(entry, cwd) {
  const child = spawn(process.execPath, [entry], {
    cwd,
    env: { ...process.env, HOST: "127.0.0.1", PORT: "0" },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { child.output += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { child.output += chunk; });
  return child;
}

function signalProcessTree(child, signal) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
    return;
  }
  if (child.pid !== undefined) {
    try { process.kill(-child.pid, signal); } catch { }
  }
}

async function stopProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  signalProcessTree(child, "SIGTERM");
  await Promise.race([
    new Promise((resolveExit) => child.once("exit", resolveExit)),
    delay(3_000),
  ]);
  if (child.exitCode === null && child.signalCode === null) {
    signalProcessTree(child, "SIGKILL");
    await Promise.race([
      new Promise((resolveExit) => child.once("exit", resolveExit)),
      delay(1_000),
    ]);
  }
}

async function runBuild() {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const build = spawn(npm, ["run", "build"], {
    cwd: projectRoot,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  build.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  build.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  const [code, signal] = await new Promise((resolveResult, reject) => {
    build.once("error", reject);
    build.once("exit", (exitCode, exitSignal) => resolveResult([exitCode, exitSignal]));
  });
  assert.equal(code, 0, `npm run build failed (signal ${signal ?? "none"}):\n${output}`);
}

async function waitForOutput(child, pattern, description) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`${description} exited before becoming ready:\n${child.output}`);
    }
    const match = child.output.match(pattern);
    if (match) return match;
    await delay(100);
  }
  throw new Error(`${description} did not become ready:\n${child.output}`);
}

async function request(baseUrl, pathname, body) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${pathname} returned HTTP ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

try {
  await runBuild();

  fixture = startNode(fixtureEntry, projectRoot);
  const fixtureMatch = await waitForOutput(
    fixture,
    /Live tool runner MCP example: (http:\/\/127\.0\.0\.1:\d+\/mcp)/,
    "Live tool runner MCP example",
  );
  fixtureUrl = fixtureMatch[1];

  app = startNode(appEntry, workDirectory);
  const appMatch = await waitForOutput(
    app,
    /MCP Connection Playground: (http:\/\/127\.0\.0\.1:\d+)/,
    "MCP Connection Playground",
  );
  appUrl = appMatch[1];

  const profile = {
    id: serverId,
    name: "MCP catalog recovery smoke",
    transport: "http",
    url: fixtureUrl,
  };
  const connection = await request(`${appUrl}`, "/api/playground/connect", { profile });
  assert.equal(connection.state?.connected, true, "the app connected to the independent MCP fixture");
  assert.equal(connection.state?.profileId, serverId, "the connected profile is selected");
  connected = true;

  const catalog = await request(appUrl, "/api/tool-catalog");
  const catalogTools = catalog.tools.filter((tool) => tool.serverId === serverId);
  assert.deepEqual(
    catalogTools.map((tool) => tool.name),
    ["echo", "intentional_error"],
    "the formal tool catalog entry point discovers every paginated fixture tool",
  );
  const echo = catalogTools.find((tool) => tool.name === "echo");
  assert.ok(echo, "the catalog includes the echo tool");
  assert.deepEqual(echo.inputSchema.required, ["text"], "echo requires the text argument");

  const errorCall = await request(
    appUrl,
    `/api/tool-catalog/${encodeURIComponent(serverId)}/intentional_error/call`,
    { arguments: {} },
  );
  assert.equal(errorCall.request?.method, "tools/call", "the error call uses the MCP tools/call method");
  assert.equal(errorCall.result?.isError, true, "the fixture's intentional tool error reaches the catalog API");
  assert.equal(errorCall.result?.content?.[0]?.text, "这是示例服务器有意返回的工具错误。");

  const text = "MCP catalog recovery uses the real tool result: 你好，MCP！";
  const echoCall = await request(
    appUrl,
    `/api/tool-catalog/${encodeURIComponent(serverId)}/echo/call`,
    { arguments: { text } },
  );
  assert.deepEqual(
    echoCall.request,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "echo", arguments: { text } },
    },
    "the catalog API reports the parameterized JSON-RPC request sent to MCP",
  );
  assert.notEqual(echoCall.result?.isError, true, "echo succeeds after the intentional MCP tool error");
  assert.deepEqual(echoCall.result?.structuredContent, { echoed: text }, "the real structured result echoes the parameter");
  assert.equal(echoCall.result?.content?.find((item) => item.type === "text")?.text, text, "the real text result echoes the parameter");
  assert.ok(typeof echoCall.durationMs === "number", "the catalog response includes call timing");
  assert.equal(typeof echoCall.snippets?.nodejs, "string", "successful catalog calls include generated snippets");

  console.log(JSON.stringify({
    status: "passed",
    build: "npm run build",
    profile: { id: serverId, transport: profile.transport, endpoint: fixtureUrl },
    discoveredTools: catalogTools.map((tool) => tool.name),
    recoveredAfter: "intentional_error",
    call: echoCall.request,
    result: echoCall.result,
  }, null, 2));
  console.log("MCP 工具目录恢复冒烟检查通过：已执行构建、连接独立 MCP 服务、通过正式工具目录入口发现分页工具，并核对错误后的带参 echo 真实结果。");
} finally {
  if (appUrl && connected && app?.exitCode === null && app?.signalCode === null) {
    await request(appUrl, `/api/playground/disconnect/${encodeURIComponent(serverId)}`, {}).catch(() => {});
  }
  await stopProcess(app);
  await stopProcess(fixture);
  await rm(workDirectory, { recursive: true, force: true });
}
