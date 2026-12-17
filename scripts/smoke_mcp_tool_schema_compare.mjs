import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const leftServerId = "tool-schema-compare-v1-smoke";
const rightServerId = "tool-schema-compare-v2-smoke";
const leftServerPath = resolve(projectRoot, "examples/tool-catalog-diff/v1-server.mjs");
const rightServerPath = resolve(projectRoot, "examples/tool-catalog-diff/v2-server.mjs");
const scratchRoot = resolve(projectRoot, ".tmp");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "tool-schema-compare-smoke-"));

let appChild;
let appOutput = "";
let startupError;
const connectedServerIds = new Set();

function signalProcessTree(target, signal) {
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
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
  assert.ok(response.ok, `${body === undefined ? "GET" : "POST"} ${path} returned HTTP ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

async function compare(leftId, rightId, toolName) {
  const query = new URLSearchParams({ leftServerId: leftId, rightServerId: rightId, toolName });
  return request(`/api/tool-catalog/schema-compare?${query}`);
}

try {
  const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
  appChild = spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts")], {
    cwd: workDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  appChild.once("error", (error) => { startupError = error; });
  appChild.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  appChild.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  await waitForApp();

  const leftConnection = await request("/api/playground/connect", {
    profile: {
      id: leftServerId,
      name: "工具 Schema 升级前",
      transport: "stdio",
      command: process.execPath,
      args: [leftServerPath],
      cwd: projectRoot,
    },
  });
  assert.equal(leftConnection.state?.connected, true, "the application connects to the first local stdio MCP server");
  connectedServerIds.add(leftServerId);

  const rightConnection = await request("/api/playground/connect/add", {
    profile: {
      id: rightServerId,
      name: "工具 Schema 升级后",
      transport: "stdio",
      command: process.execPath,
      args: [rightServerPath],
      cwd: projectRoot,
    },
  });
  assert.ok(rightConnection.state?.sessions?.some((session) => session.id === leftServerId), "the first stdio MCP connection remains active");
  assert.ok(rightConnection.state?.sessions?.some((session) => session.id === rightServerId), "the second stdio MCP connection is added alongside it");
  connectedServerIds.add(rightServerId);

  const matched = await compare(leftServerId, rightServerId, "search_records");
  assert.equal(matched.status, "matched");
  assert.deepEqual(matched.leftServer, { id: leftServerId, name: "工具 Schema 升级前" });
  assert.deepEqual(matched.rightServer, { id: rightServerId, name: "工具 Schema 升级后" });
  assert.equal(matched.leftTool.name, "search_records");
  assert.equal(matched.rightTool.name, "search_records");
  assert.equal(matched.leftTool.description, "搜索记录（升级前版本）。");
  assert.equal(matched.rightTool.description, "搜索记录（升级后版本）。");
  assert.deepEqual(matched.diff.toolDescriptionChanges, [{
    toolName: "search_records",
    before: "搜索记录（升级前版本）。",
    after: "搜索记录（升级后版本）。",
  }]);

  const parameterChange = (name) => matched.diff.parameterChanges.find((change) => change.name === name);
  assert.deepEqual(parameterChange("limit"), {
    toolName: "search_records",
    name: "limit",
    kind: "changed",
    before: { type: "integer", required: false, description: "最多返回条数。" },
    after: { type: "number", required: true, description: "最多返回条数（现为必填）。" },
    changedFields: ["required", "type", "description"],
  }, "parameter comparison includes type, required status, and description changes");
  assert.deepEqual(parameterChange("region"), {
    toolName: "search_records",
    name: "region",
    kind: "changed",
    before: { type: "string", required: false, description: "区域代码。" },
    after: { type: "array", required: false, description: "区域代码列表（类型已变化）。" },
    changedFields: ["type", "description"],
  });
  assert.deepEqual(parameterChange("workspace"), {
    toolName: "search_records",
    name: "workspace",
    kind: "added",
    after: { type: "string", required: true, description: "工作区标识（新增必填参数）。" },
  });
  assert.deepEqual(parameterChange("category"), {
    toolName: "search_records",
    name: "category",
    kind: "removed",
    before: { type: "string", required: false, description: "分类筛选值。" },
  });
  assert.deepEqual(parameterChange("categoryId"), {
    toolName: "search_records",
    name: "categoryId",
    kind: "added",
    after: { type: "string", required: false, description: "分类标识（参数已改名）。" },
  });
  assert.deepEqual(matched.diff.addedTools, [], "a matched tool comparison has no whole-tool additions");
  assert.deepEqual(matched.diff.removedTools, [], "a matched tool comparison has no whole-tool removals");

  const leftOnly = await compare(leftServerId, rightServerId, "list_categories");
  assert.equal(leftOnly.status, "left_only");
  assert.equal(leftOnly.leftTool.name, "list_categories");
  assert.equal(leftOnly.rightTool, null);
  assert.deepEqual(leftOnly.diff.removedTools.map((tool) => tool.name), ["list_categories"]);
  assert.deepEqual(leftOnly.diff.addedTools, []);

  const rightOnly = await compare(leftServerId, rightServerId, "get_record");
  assert.equal(rightOnly.status, "right_only");
  assert.equal(rightOnly.leftTool, null);
  assert.equal(rightOnly.rightTool.name, "get_record");
  assert.deepEqual(rightOnly.diff.addedTools.map((tool) => tool.name), ["get_record"]);
  assert.deepEqual(rightOnly.diff.removedTools, []);

  const notFound = await compare(leftServerId, rightServerId, "missing_from_both_servers");
  assert.equal(notFound.status, "not_found");
  assert.equal(notFound.leftTool, null);
  assert.equal(notFound.rightTool, null);
  assert.deepEqual(notFound.diff, {
    addedTools: [],
    removedTools: [],
    parameterChanges: [],
    toolDescriptionChanges: [],
  });

  const history = await request("/api/tool-call-history");
  assert.deepEqual(history.calls, [], "listing and comparing schemas sends no tools/call requests and creates no call-history entries");
  console.log("MCP 工具 Schema 对照冒烟通过：已连接两版本地 stdio 服务，验证工具说明、参数变化、单侧和不存在工具，工具调用历史保持为空。");
} finally {
  if (appChild && appChild.exitCode === null) {
    for (const serverId of connectedServerIds) {
      await request(`/api/playground/disconnect/${encodeURIComponent(serverId)}`, {}).catch(() => {});
    }
    const exited = new Promise((resolveExit) => appChild.once("exit", resolveExit));
    signalProcessTree(appChild, "SIGTERM");
    await Promise.race([exited, delay(2_000)]);
    if (appChild.exitCode === null) {
      signalProcessTree(appChild, "SIGKILL");
      await Promise.race([exited, delay(2_000)]);
    }
  }
  await rm(workDirectory, { recursive: true, force: true });
  await rmdir(scratchRoot).catch(() => {});
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (startupError) throw new Error(`Could not start the app: ${startupError.message}\n${appOutput}`);
    if (appChild.exitCode !== null) throw new Error(`App exited early:\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch {
      // The app may still be starting.
    }
    await delay(200);
  }
  throw new Error(`App did not become ready:\n${appOutput}`);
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
