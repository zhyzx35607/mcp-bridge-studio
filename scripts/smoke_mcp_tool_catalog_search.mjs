import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serverId = "mcp-tool-catalog-search-smoke";
const serverPath = resolve(projectRoot, "examples/tool-recipes/server.mjs");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const scratchRoot = resolve(process.env.TMPDIR || tmpdir(), "mcp-bridge-studio-tool-catalog-search-smoke");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "workspace-"));
let child;
let browser;
let appOutput = "";
let startupError;
let connected = false;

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

try {
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
  const { chromium } = await import("playwright");
  const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
  child = spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts")], {
    cwd: workDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.once("error", (error) => { startupError = error; });
  child.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  await waitForApp();

  const profile = {
    id: serverId,
    name: "工具目录搜索示例",
    transport: "stdio",
    command: process.execPath,
    args: [serverPath],
    cwd: projectRoot,
  };
  const connection = await request("/api/playground/connect", { profile });
  assert.equal(connection.state?.connected, true, "本地 stdio MCP 示例服务器已连接");
  connected = true;
  const catalog = await request("/api/tool-catalog");
  assert.ok(catalog.tools.some((tool) => tool.serverId === serverId && tool.name === "read_notes_directory"), "工具目录发现真实示例工具");

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  const serverErrors = [];
  const toolCallRequests = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 500) serverErrors.push(`${response.status()} ${response.url()}`);
  });
  page.on("request", (requestEvent) => {
    const pathname = new URL(requestEvent.url()).pathname;
    if (requestEvent.method() === "POST" && /^\/api\/tool-catalog\/[^/]+\/[^/]+\/call$/.test(pathname)) {
      toolCallRequests.push(requestEvent.url());
    }
  });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseUrl });
  await page.goto(baseUrl);
  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });

  await page.locator("#tool-catalog-search").fill("read_notes_directory");
  const readTool = page.locator(".tool-catalog-item").filter({ hasText: "read_notes_directory" });
  assert.equal(await readTool.count(), 1, "按工具名称搜索显示 read_notes_directory");

  await page.locator("#tool-catalog-search").fill("索引");
  const indexTool = page.locator(".tool-catalog-item");
  assert.equal(await indexTool.count(), 1, "按工具描述搜索显示一个结果");
  assert.equal(await indexTool.locator("strong").textContent(), "write_markdown_index", "描述中的索引匹配写入索引工具");

  await page.locator("#tool-catalog-search").fill("示例笔记目录路径");
  const parameterDescriptionTool = page.locator(".tool-catalog-item").filter({ hasText: "read_notes_directory" });
  assert.equal(await parameterDescriptionTool.count(), 1, "按参数说明搜索显示 read_notes_directory");
  await parameterDescriptionTool.locator(".tool-catalog-item-main").click();
  const directoryField = page.locator('#tool-catalog-detail [data-field="directory"]');
  await directoryField.waitFor({ state: "visible" });
  assert.equal(await directoryField.count(), 1, "工具详情渲染 directory 参数");
  assert.match(await page.locator("#tool-catalog-detail .tool-catalog-field-help").textContent(), /示例笔记目录路径/, "参数说明展示预期路径帮助文本");

  const templateButton = page.locator(".tool-catalog-input-form [data-copy-json-template]");
  await templateButton.click();
  await page.getByRole("button", { name: "已复制", exact: true }).waitFor();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    JSON.stringify({ directory: "示例" }, null, 2),
    "复制的 JSON 模板包含示例目录参数",
  );
  assert.deepEqual(toolCallRequests, [], "复制 JSON 模板不会向工具调用 API 发送请求");
  const history = await request("/api/tool-call-history");
  assert.deepEqual(history.calls, [], "搜索和复制模板不会生成工具调用历史");

  assert.deepEqual(pageErrors, [], `浏览器页面错误：${pageErrors.join("；")}`);
  assert.deepEqual(consoleErrors, [], `浏览器控制台错误：${consoleErrors.join("；")}`);
  assert.deepEqual(serverErrors, [], `出现 HTTP 5xx 响应：${serverErrors.join("；")}`);
  console.log("MCP 工具目录搜索浏览器冒烟通过：名称和描述搜索、参数说明、JSON 模板剪贴板及零工具调用均已验证。");
} finally {
  await browser?.close().catch(() => {});
  if (child && child.exitCode === null) {
    if (connected) await request(`/api/playground/disconnect/${serverId}`, {}).catch(() => {});
    signalProcessTree(child, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree(child, "SIGKILL");
  }
  await rm(workDirectory, { recursive: true, force: true });
  await rmdir(scratchRoot).catch(() => {});
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (startupError) throw new Error(`Could not start the app: ${startupError.message}\n${appOutput}`);
    if (child.exitCode !== null) throw new Error(`App exited early:\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch {}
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
