import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const v1Server = resolve(projectRoot, "examples/tool-catalog-diff/v1-server.mjs");
const v2Server = resolve(projectRoot, "examples/tool-catalog-diff/v2-server.mjs");
const connectionId = "tool-catalog-diff-smoke";
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const scratchRoot = resolve(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "tool-catalog-diff-smoke-"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
const { chromium } = await import("playwright");
const child = spawn(process.execPath, ["--import", "tsx", resolve(projectRoot, "src/server.ts")], {
  cwd: workDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
child.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
child.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
let browser;

function signalProcessTree(target, signal) {
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* The process group may have exited. */ }
  }
}

async function request(path, body, method = body === undefined ? "GET" : "POST") {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${method} ${path} returned HTTP ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

try {
  await waitForApp();
  await request("/api/connections", {
    connection: {
      id: connectionId,
      name: "工具目录升级对照示例",
      transport: "stdio",
      command: process.execPath,
      args: [v1Server],
      cwd: projectRoot,
    },
  });

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto(baseUrl);
  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator("#tool-catalog-profile").selectOption(connectionId);
  await page.locator("#tool-catalog-connect-button").click();
  await page.waitForFunction((id) => Array.from(document.querySelectorAll(".tool-catalog-item strong"))
    .some((item) => item.textContent === "legacy_export"), connectionId, { timeout: 60_000 });

  const firstCatalog = await request(`/api/tool-catalog?snapshotSmoke=${connectionId}`);
  assert.ok(firstCatalog.tools.some((tool) => tool.serverId === connectionId && tool.name === "legacy_export"), "the first real MCP version exposes its original tools");
  const snapshotSavedResponse = page.waitForResponse((response) =>
    response.url().includes("/api/tool-catalog/snapshots") && response.request().method() === "POST");
  await page.locator("#tool-catalog-save-snapshot").click();
  const snapshotResponse = await snapshotSavedResponse;
  assert.ok(snapshotResponse.ok(), `saving the tool snapshot returned HTTP ${snapshotResponse.status()}`);
  const saved = await snapshotResponse.json();
  const snapshotId = saved.snapshot?.id ?? saved.id;
  assert.ok(snapshotId, "the first tool list was saved as a named snapshot");

  const firstSnapshot = await request(`/api/tool-catalog/snapshots?serverId=${encodeURIComponent(connectionId)}`);
  const snapshots = firstSnapshot.snapshots ?? firstSnapshot;
  assert.ok(snapshots.some((snapshot) => snapshot.id === snapshotId), "the saved snapshot can be listed for this connection");

  await request("/api/connections", {
    connection: {
      id: connectionId,
      name: "工具目录升级对照示例",
      transport: "stdio",
      command: process.execPath,
      args: [v2Server],
      cwd: projectRoot,
    },
  });
  await request(`/api/playground/disconnect/${encodeURIComponent(connectionId)}`, {});
  await page.reload();
  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator("#tool-catalog-profile").selectOption(connectionId);
  const reconnectResponse = page.waitForResponse((response) =>
    response.url().includes(`/api/playground/connect/add`) && response.request().method() === "POST");
  await page.locator("#tool-catalog-connect-button").click();
  assert.ok((await reconnectResponse).ok(), "the application reconnects to the upgraded MCP server");
  await page.waitForFunction(() => Array.from(document.querySelectorAll(".tool-catalog-item strong"))
    .some((item) => item.textContent === "get_record"), undefined, { timeout: 60_000 });

  const compareSelect = page.locator("#tool-catalog-snapshot");
  await compareSelect.selectOption(snapshotId);
  const comparisonResponsePromise = page.waitForResponse((response) =>
    response.url().includes(`/api/tool-catalog/snapshots/${encodeURIComponent(snapshotId)}/diff`));
  await page.locator("#tool-catalog-compare-snapshot").click();
  const compareResponse = await comparisonResponsePromise;
  assert.ok(compareResponse.ok(), `comparing snapshots returned HTTP ${compareResponse.status()}`);
  const result = await compareResponse.json();
  assert.ok(result.diff, "the snapshot comparison returns a structured tool-list diff");
  const addedTools = new Set(result.diff.addedTools.map((tool) => tool.name));
  const removedTools = new Set(result.diff.removedTools.map((tool) => tool.name));
  assert.deepEqual(addedTools, new Set(["export_records", "get_record"]), "new tools are reported independent of server list order");
  assert.deepEqual(removedTools, new Set(["legacy_export", "list_categories"]), "removed tools are reported independent of server list order");
  const parameterChange = (name) => result.diff.parameterChanges.find((change) => change.toolName === "search_records" && change.name === name);
  assert.deepEqual(parameterChange("limit"), {
    toolName: "search_records",
    name: "limit",
    kind: "changed",
    before: { type: "integer", required: false, description: "最多返回条数。" },
    after: { type: "number", required: true, description: "最多返回条数（现为必填）。" },
    changedFields: ["required", "type", "description"],
  }, "the comparison reports changed parameter type, required status, and description");
  assert.deepEqual(parameterChange("includeArchived")?.before, { type: "boolean", required: false, description: "是否包含归档记录。" });
  assert.deepEqual(parameterChange("includeArchived")?.after, { type: "boolean", required: true, description: "是否包含归档记录（现为必填）。" });
  assert.deepEqual(parameterChange("region")?.before, { type: "string", required: false, description: "区域代码。" });
  assert.deepEqual(parameterChange("region")?.after, { type: "array", required: false, description: "区域代码列表（类型已变化）。" });
  assert.deepEqual(parameterChange("workspace"), {
    toolName: "search_records",
    name: "workspace",
    kind: "added",
    after: { type: "string", required: true, description: "工作区标识（新增必填参数）。" },
  }, "newly added required parameters include their current value");
  assert.deepEqual(parameterChange("category"), {
    toolName: "search_records",
    name: "category",
    kind: "removed",
    before: { type: "string", required: false, description: "分类筛选值。" },
  }, "a renamed parameter is shown as the old name being removed");
  assert.deepEqual(parameterChange("categoryId"), {
    toolName: "search_records",
    name: "categoryId",
    kind: "added",
    after: { type: "string", required: false, description: "分类标识（参数已改名）。" },
  }, "a renamed parameter is shown as the new name being added");
  await page.waitForFunction(() => document.querySelector("#tool-catalog-diff")?.textContent?.includes("get_record"), undefined, { timeout: 60_000 });
  const diffText = await page.locator("#tool-catalog-diff").textContent();
  assert.match(diffText, /get_record/, "the comparison view shows the added tool");
  assert.match(diffText, /list_categories|legacy_export/, "the comparison view shows removed tools");
  assert.match(diffText, /includeArchived/, "the comparison view shows the changed parameter");
  assert.match(diffText, /选填/);
  assert.match(diffText, /必填/);
  assert.match(diffText, /region/);
  assert.match(diffText, /category/);
  assert.match(diffText, /categoryId/);
  assert.match(diffText, /string/);
  assert.match(diffText, /array/);

  const history = await request("/api/tool-call-history");
  assert.deepEqual(history.calls, [], "listing and comparing tools does not execute them or create call-history entries");

  console.log("工具目录升级对照冒烟测试通过：真实连接 v1/v2 MCP 服务、保存快照并显示工具及参数变化；对照过程没有调用工具。");
} finally {
  await browser?.close().catch(() => {});
  if (child.exitCode === null) {
    signalProcessTree(child, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree(child, "SIGKILL");
  }
  await rm(workDirectory, { recursive: true, force: true });
  await rmdir(scratchRoot).catch(() => {});
}

async function waitForApp() {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Node app exited early:\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch {
      // The application is still starting.
    }
    await delay(200);
  }
  throw new Error(`Node application did not become ready:\n${appOutput}`);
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
