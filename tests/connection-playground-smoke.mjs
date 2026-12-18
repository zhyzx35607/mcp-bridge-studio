import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/connection-playground-server.mjs");
const comparisonFailureServer = resolve(projectRoot, "tests/fixtures/comparison-failure-server.mjs");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
await mkdir(resolve(projectRoot, ".tmp"), { recursive: true });
const storageDirectory = await mkdtemp(resolve(projectRoot, ".tmp/connection-playground-smoke-"));
const child = spawn(process.execPath, ["--import", "tsx", resolve(projectRoot, "src/server.ts")], {
  cwd: storageDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
let bridgeChild;
let bridgeOutput = "";
if (child) {
  child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
}

function signalProcessTree(target, signal) {
  if (process.platform === "win32") {
    target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (target.pid !== undefined) {
    try {
      process.kill(-target.pid, signal);
    } catch {
      // The process group may already have exited.
    }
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

try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child?.exitCode !== null && child?.exitCode !== undefined) {
      throw new Error(`Node app exited early:\n${output}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // The HTTP listener is still starting.
    }
    await delay(200);
  }
  assert.ok(ready, `Connection playground did not become ready:\n${output}`);
  const page = await fetch(baseUrl);
  assert.ok(page.ok && (await page.text()).includes("填入提示词示例"), "浏览器连接页由 Node 应用提供");

  const profile = {
    id: "connection-playground-smoke",
    name: "Included example server",
    transport: "stdio",
    command: process.execPath,
    args: [exampleServer],
    cwd: projectRoot,
  };
  const connected = await request("/api/playground/connect", { profile });
  assert.equal(connected.state?.connected, true, "the example stdio server connects");

  const status = await request("/api/playground/state");
  const tools = status.tools ?? [];
  const resources = status.resources ?? [];
  const greet = tools.find((tool) => tool.name === "greet");
  const workflowToolPayload = await request("/api/tools");
  const workflowTools = Array.isArray(workflowToolPayload) ? workflowToolPayload : workflowToolPayload.tools;
  assert.ok(workflowTools.some((tool) => tool.name === "greet"), "the workflow composer sees tools from the active playground connection");
  assert.ok(greet, "greet is discovered from the live example server");
  assert.ok(greet.inputSchema.properties.tone.enum.includes("professional"), "the advertised enum schema is preserved");
  assert.ok(resources.some((resource) => resource.uri === "example://playground/welcome"), "the example resource is discovered");

  const resource = await request("/api/playground/resources/read", { uri: "example://playground/welcome" });
  assert.ok(JSON.stringify(resource.result).includes("Welcome to the MCP connection playground"), "the advertised resource can be read through the playground");

  const call = await request("/api/playground/tools/greet/call", {
    arguments: { name: "Ada", tone: "professional", excited: true },
  });
  assert.ok(JSON.stringify(call.result).includes("Good day, Ada!"), "the real server returns the greeting result");
  assert.ok(Number.isFinite(call.durationMs) && call.durationMs >= 0, "the call includes its duration");
  assert.deepEqual(call.request, {
    jsonrpc: "2.0",
    id: call.request.id,
    method: "tools/call",
    params: { name: "greet", arguments: { name: "Ada", tone: "professional", excited: true } },
  }, "the response contains a copyable JSON-RPC request example");
  assert.equal(call.request.jsonrpc, "2.0");
  const workflowRun = await request("/api/workflows/run-step", {
    workflow: {
      id: "playground-workflow-smoke",
      name: "Greet a person",
      inputs: [{ name: "name", required: true }],
      steps: [{ id: "greeting", tool: "greet", arguments: { name: { $input: "name" } } }],
    },
    stepId: "greeting",
    inputs: { name: "Ada" },
    priorResults: {},
  });
  assert.ok(JSON.stringify(workflowRun.result).includes("Hello, Ada."), "the workflow composer can run a tool from the active playground connection");

  const comparisonFailureProfile = {
    id: "connection-playground-compare-failure",
    name: "Comparison failure fixture",
    transport: "stdio",
    command: process.execPath,
    args: [comparisonFailureServer],
    cwd: projectRoot,
  };
  const existingHistory = await request("/api/tool-call-history");
  const existingHistoryIds = new Set(existingHistory.calls.map((entry) => entry.id));
  const addedComparisonSession = await request("/api/playground/connect/add", { profile: comparisonFailureProfile });
  assert.equal(addedComparisonSession.state?.connected, true, "a second stdio fixture connects without replacing the first session");

  const comparisonArguments = { name: "Compare Ada", tone: "professional", excited: true };
  const comparisonResponse = await request("/api/playground/tools/greet/compare", {
    leftSessionId: profile.id,
    rightSessionId: comparisonFailureProfile.id,
    arguments: comparisonArguments,
  });
  assert.equal(comparisonResponse.left.ok, true, "the successful side remains available when the other side fails");
  assert.equal(comparisonResponse.left.profileName, profile.name);
  assert.ok(JSON.stringify(comparisonResponse.left.result).includes("Good day, Compare Ada!"));
  assert.equal(comparisonResponse.right.ok, false, "the failed side is represented independently");
  assert.equal(comparisonResponse.right.profileName, comparisonFailureProfile.name);
  assert.match(comparisonResponse.right.error, /comparison fixture rejected this call/i);
  assert.deepEqual(comparisonResponse.left.result && comparisonResponse.left.result.structuredContent, {
    greeting: "Good day, Compare Ada!",
    recipient: "Compare Ada",
    tone: "professional",
  });

  const historyAfterComparison = await request("/api/tool-call-history");
  const historyAfterIds = new Set(historyAfterComparison.calls.map((entry) => entry.id));
  for (const id of existingHistoryIds) {
    assert.ok(historyAfterIds.has(id), "comparison preserves existing tool-call history entries");
  }
  const comparisonHistory = historyAfterComparison.calls.filter((entry) =>
    entry.toolName === "greet" && JSON.stringify(entry.arguments) === JSON.stringify(comparisonArguments));
  assert.equal(comparisonHistory.length, 2, "comparison saves one call record for each session");
  const successfulHistoryEntry = comparisonHistory.find((entry) => entry.serverId === profile.id);
  const failedHistoryEntry = comparisonHistory.find((entry) => entry.serverId === comparisonFailureProfile.id);
  assert.ok(successfulHistoryEntry);
  assert.equal(successfulHistoryEntry.status, "success");
  assert.deepEqual(successfulHistoryEntry.result, comparisonResponse.left.result);
  assert.ok(failedHistoryEntry);
  assert.equal(failedHistoryEntry.status, "failed");
  assert.match(failedHistoryEntry.error, /comparison fixture rejected this call/i);
  assert.equal(Object.hasOwn(failedHistoryEntry, "result"), false, "a thrown MCP call is recorded without inventing a tool result");

  const bridgePort = await availablePort();
  const bridgeUrl = `http://127.0.0.1:${bridgePort}`;
  const fixtureDirectory = resolve(projectRoot, "tests/fixtures");
  bridgeChild = spawn(process.execPath, ["--import", "tsx", resolve(projectRoot, "src/server.ts"), "--demo", fixtureDirectory], {
    cwd: projectRoot,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(bridgePort) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  bridgeChild.stdout.setEncoding("utf8").on("data", (chunk) => { bridgeOutput += chunk; });
  bridgeChild.stderr.setEncoding("utf8").on("data", (chunk) => { bridgeOutput += chunk; });
  let bridgeReady = false;
  for (let attempt = 0; attempt < 600; attempt += 1) {
    if (bridgeChild.exitCode !== null) throw new Error(`HTTP MCP bridge exited early:\n${bridgeOutput}`);
    try {
      const response = await fetch(`${bridgeUrl}/api/tools`);
      if (response.ok) {
        bridgeReady = true;
        break;
      }
    } catch {
      // The HTTP MCP bridge is still starting.
    }
    await delay(200);
  }
  assert.ok(bridgeReady, `HTTP MCP bridge did not become ready:\n${bridgeOutput}`);

  const httpConnection = await request("/api/playground/connect", {
    profile: { id: "connection-playground-http-smoke", name: "HTTP bridge", transport: "http", url: `${bridgeUrl}/mcp` },
  });
  assert.equal(httpConnection.state?.connected, true, "the playground connects to a Streamable HTTP MCP server");
  const httpState = await request("/api/playground/state");
  assert.ok(httpState.tools.some((tool) => tool.name === "read_file"), "tools are discovered through Streamable HTTP");
  const workflowHttpToolPayload = await request("/api/tools");
  const workflowHttpTools = Array.isArray(workflowHttpToolPayload) ? workflowHttpToolPayload : workflowHttpToolPayload.tools;
  assert.ok(workflowHttpTools.some((tool) => tool.name === "read_file"), "the workflow composer sees tools from an HTTP connection");
  const httpCall = await request("/api/playground/tools/read_file/call", {
    arguments: { path: resolve(fixtureDirectory, "hello.txt") },
  });
  assert.ok(JSON.stringify(httpCall.result).includes("MCP bridge smoke fixture"), "a tool can be invoked over the HTTP profile");
  console.log("Connection playground smoke passed: connected over stdio and Streamable HTTP, inspected a live schema and resource, invoked tools, and received JSON-RPC examples.");
} finally {
  if (child.exitCode === null) {
    await fetch(`${baseUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
    signalProcessTree(child, "SIGTERM");
    await Promise.race([
      new Promise((resolveExit) => child.once("exit", resolveExit)),
      delay(2000),
    ]);
    signalProcessTree(child, "SIGKILL");
  }
  if (bridgeChild?.exitCode === null) {
    signalProcessTree(bridgeChild, "SIGTERM");
    await Promise.race([
      new Promise((resolveExit) => bridgeChild.once("exit", resolveExit)),
      delay(2000),
    ]);
    signalProcessTree(bridgeChild, "SIGKILL");
  }
  await rm(storageDirectory, { recursive: true, force: true });
  await rmdir(resolve(projectRoot, ".tmp")).catch(() => {});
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
