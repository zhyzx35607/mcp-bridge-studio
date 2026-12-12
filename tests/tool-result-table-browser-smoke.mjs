import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const tsxLoader = require.resolve("tsx");
const scratchRoot = resolve(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "tool-result-table-browser-smoke-"));
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const serverPath = resolve(projectRoot, "examples/tool_result_table/server.mjs");
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".cache/playwright");
const { chromium } = await import("playwright");
const app = spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts")], {
  cwd: workDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
app.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
app.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
let browser;

try {
  await waitForApp();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(baseUrl);

  await page.locator("#profile-name").fill("结果表格示例");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(serverPath);
  await page.locator("#profile-cwd").fill(projectRoot);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent?.includes("已连接"), undefined, { timeout: 45_000 });

  const ordersTool = page.locator(".tool-item").filter({ hasText: "list_orders" });
  await ordersTool.waitFor({ state: "visible" });
  await ordersTool.click();
  let toolCallCount = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "POST" && url.pathname.startsWith("/api/playground/tools/") && url.pathname.endsWith("/call")) {
      toolCallCount += 1;
    }
  });
  const callPromise = page.waitForResponse((response) => response.url() === `${baseUrl}/api/playground/tools/list_orders/call` && response.request().method() === "POST");
  await page.locator("#run-button").click();
  const callResponse = await callPromise;
  assert.ok(callResponse.ok(), `真实订单 MCP 调用返回 HTTP ${callResponse.status()}`);
  const payload = await callResponse.json();
  assert.equal(payload.result.structuredContent.orders.length, 3, "真实 MCP 返回三条结构化订单");
  assert.equal(payload.result.structuredContent.orders[0]["详情"].城市, "杭州", "结果包含嵌套中文值");

  await page.locator("#tool-result-table-view").click();
  const arraySelect = page.locator("#tool-result-table-array");
  await arraySelect.waitFor({ state: "visible" });
  const orderOption = await arraySelect.locator("option").evaluateAll((options) => {
    const option = options.find((candidate) => candidate.textContent.includes("structuredContent.orders"));
    return option && { value: option.value, label: option.textContent };
  });
  assert.ok(orderOption, "数组选择器提供结构化订单列表");
  await arraySelect.selectOption(orderOption.value);
  const grid = page.locator(".tool-result-table-grid");
  await grid.waitFor({ state: "visible" });
  assert.equal(await grid.locator("tbody tr").count(), 3, "选择结果数组后显示全部订单");
  assert.equal(await page.locator("#raw-result-details").isVisible(), true, "表格视图保留原始结果入口");

  const filter = page.locator("#tool-result-table-filter");
  await filter.fill("杭州");
  await page.waitForFunction(() => document.querySelectorAll(".tool-result-table-grid tbody tr").length === 2);
  assert.match(await grid.locator("tbody tr").first().textContent(), /订单-003/, "筛选后仍按源结果顺序排列");
  const amountHeader = grid.locator("thead .tool-result-table-sort").filter({ hasText: "金额" });
  await amountHeader.click();
  assert.match(await grid.locator("tbody tr").first().textContent(), /订单-001/, "第一次点击金额列后按数值升序排序");
  await amountHeader.click();
  assert.match(await grid.locator("tbody tr").first().textContent(), /订单-003/, "第二次点击金额列后按数值降序排序");
  await page.locator(".tool-result-table-columns > summary").click();
  await page.getByLabel("状态", { exact: true }).uncheck();
  await page.waitForFunction(() => !document.querySelector(".tool-result-table-grid thead")?.textContent?.includes("状态"));

  const downloadPromise = page.waitForEvent("download");
  await page.locator("#tool-result-table-download").click();
  const download = await downloadPromise;
  assert.match(download.suggestedFilename(), /\.csv$/i, "下载文件为 CSV");
  const csv = (await readFile(await download.path(), "utf8")).replace(/^\uFEFF/, "");
  const [headers, ...rows] = parseCsv(csv);
  assert.deepEqual(headers, ["订单编号", "客户", "金额", "详情"], "CSV 列名符合列选择并已隐藏状态列");
  assert.equal(rows.length, 2, "CSV 只包含关键词筛选后的两行");
  assert.deepEqual(rows.map((row) => row[0]).sort(), ["订单-001", "订单-003"], "CSV 保留中文订单编号");
  assert.ok(rows.every((row) => row.length === headers.length), "CSV 每行都与导出列数一致");
  assert.ok(rows.every((row) => row[3].includes("杭州")), "CSV 中的嵌套 JSON 保留中文城市值");
  const amounts = rows.map((row) => Number(row[2]));
  assert.ok(amounts[0] > amounts[1], "CSV 遵循当前金额降序排列");
  assert.equal(toolCallCount, 1, "切换表格、筛选、排序、隐藏列和导出 CSV 均未再次调用 MCP 工具");

  const statusTool = page.locator(".tool-item").filter({ hasText: "get_status" });
  await statusTool.click();
  const statusCallPromise = page.waitForResponse((response) => response.url() === `${baseUrl}/api/playground/tools/get_status/call` && response.request().method() === "POST");
  await page.locator("#run-button").click();
  const statusResponse = await statusCallPromise;
  assert.ok(statusResponse.ok(), `普通文本 MCP 调用返回 HTTP ${statusResponse.status()}`);
  assert.equal(toolCallCount, 2, "普通文本回归只增加了预期的一次 MCP 调用");
  await page.locator("#result-content").getByText("服务运行正常，当前没有可转换成表格的列表。", { exact: true }).waitFor();

  await browser.close();
  console.log("工具结果表格浏览器冒烟通过：真实 MCP 调用、筛选、排序、隐藏列、CSV 独立解析、操作不重调工具及普通文本回归均正常。");
} catch (error) {
  if (appOutput) error.message += `\n应用日志：\n${appOutput}`;
  throw error;
} finally {
  await browser?.close().catch(() => {});
  if (app.exitCode === null) {
    signalProcessTree(app, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => app.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree(app, "SIGKILL");
  }
  await rm(workDirectory, { recursive: true, force: true });
  await rmdir(scratchRoot).catch(() => {});
}

// 独立于应用导出的 CSV 实现，按 RFC 4180 的双引号规则解析下载内容。
function parseCsv(input) {
  const records = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') { field += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === ",") { row.push(field); field = ""; }
    else if (char === "\r" || char === "\n") {
      if (char === "\r" && input[index + 1] === "\n") index += 1;
      row.push(field); records.push(row); row = []; field = "";
    } else field += char;
  }
  if (quoted) throw new Error("CSV 字段引号未闭合");
  if (field !== "" || row.length > 0) { row.push(field); records.push(row); }
  return records;
}

function signalProcessTree(target, signal) {
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* 进程组可能已退出。 */ }
  }
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (app.exitCode !== null) throw new Error(`Node 应用提前退出：\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* 应用仍在启动。 */ }
    await delay(200);
  }
  throw new Error(`Node 应用未就绪：\n${appOutput}`);
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("无法选择本地冒烟测试端口");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
