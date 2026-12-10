import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/connection-playground-server.mjs");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const scratchRoot = resolve(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "tool-call-history-smoke-"));
const previousTmpDirectory = process.env.TMPDIR;
process.env.TMPDIR = workDirectory;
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
  await waitForApp();
  const profile = {
    id: "tool-call-history-smoke",
    name: "工具调用历史示例",
    transport: "stdio",
    command: process.execPath,
    args: [exampleServer],
    cwd: projectRoot,
  };
  const connected = await request("/api/playground/connect", { profile });
  assert.equal(connected.state?.connected, true, "本地 stdio MCP 示例服务器已连接");
  const catalog = await request("/api/tool-catalog");
  const greetingTool = catalog.tools.find((tool) => tool.serverId === profile.id && tool.name === "greet");
  assert.ok(greetingTool?.id, "真实 MCP 工具目录提供 greet 工具 ID");

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto(baseUrl);
  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator("#tool-catalog-search").fill("greet");
  await page.locator(".tool-catalog-item-main").filter({ hasText: "greet" }).click();
  const detail = page.locator("#tool-catalog-detail");
  await detail.locator('[data-field="name"]').fill("Ada");
  await detail.locator('[data-field="tone"]').selectOption("professional");
  await detail.locator('[data-field="excited"]').check();

  const callButton = detail.locator(".tool-catalog-run-actions button[type=submit]");
  const firstCallPromise = page.waitForResponse((response) => response.url().includes("/api/tool-catalog/tool-call-history-smoke/greet/call"));
  await callButton.click();
  const firstCallResponse = await firstCallPromise;
  assert.ok(firstCallResponse.ok(), `首次真实工具调用返回 HTTP ${firstCallResponse.status()}`);
  const firstCall = await firstCallResponse.json();
  assert.equal(firstCall.result.structuredContent.greeting, "Good day, Ada!");

  const firstHistory = await request("/api/tool-call-history?serverId=tool-call-history-smoke&toolName=greet&q=Ada");
  assert.equal(firstHistory.calls.length, 1, "真实调用已写入历史并可按服务器、工具和关键字检索");
  const savedCall = firstHistory.calls[0];
  assert.deepEqual(savedCall.arguments, { name: "Ada", tone: "professional", excited: true });
  assert.equal(savedCall.result.structuredContent.greeting, "Good day, Ada!");
  assert.ok(Number.isFinite(savedCall.durationMs) && savedCall.durationMs >= 0, "历史记录保留执行耗时");
  assert.ok(Number.isFinite(Date.parse(savedCall.executedAt)), "历史记录保留执行时间");
  const callDetail = await request(`/api/tool-call-history/${encodeURIComponent(savedCall.id)}`);
  assert.deepEqual(callDetail.call.arguments, savedCall.arguments, "单条历史详情可重新读取原始参数");
  assert.deepEqual(callDetail.call.result, savedCall.result, "单条历史详情保留工具返回结果");
  const timeRange = await request(`/api/tool-call-history?toolName=greet&from=${encodeURIComponent(savedCall.executedAt)}&to=${encodeURIComponent(savedCall.executedAt)}`);
  assert.equal(timeRange.calls.length, 1, "历史记录支持按时间范围筛选");
  const noMatches = await request("/api/tool-call-history?toolName=read_file");
  assert.equal(noMatches.calls.length, 0, "工具筛选会排除其他工具的调用");

  await page.locator("#call-history-tab").click();
  await page.locator("#tool-catalog-history-view").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector("[data-global-history-status]")?.textContent === "找到 1 条调用记录");
  const globalHistory = page.locator("#tool-catalog-history-content");
  assert.equal(await globalHistory.locator("[data-history-entry]").count(), 1, "全局调用记录入口展示真实历史");
  await globalHistory.locator("[data-global-history-tool]").selectOption("tool-call-history-smoke:greet");
  await page.waitForFunction(() => document.querySelector("[data-global-history-status]")?.textContent === "找到 1 条调用记录");
  await globalHistory.locator("[data-global-history-query]").fill("Ada");
  await page.waitForFunction(() => document.querySelector("[data-global-history-status]")?.textContent === "找到 1 条调用记录");
  await globalHistory.getByRole("button", { name: "打开并载入参数" }).click();
  await page.waitForFunction(() => document.querySelector("#tool-catalog-detail [data-field=\"name\"]")?.value === "Ada");

  const historyPanel = detail.locator("[data-call-history]");
  await historyPanel.waitFor({ state: "visible" });
  const historyStatus = historyPanel.locator("[data-history-status]");
  await page.waitForFunction(() => document.querySelector("[data-history-status]")?.textContent === "找到 1 条调用记录");
  await historyPanel.locator("[data-history-tool]").selectOption("tool-call-history-smoke:greet");
  await page.waitForFunction(() => document.querySelector("[data-history-status]")?.textContent === "找到 1 条调用记录");
  await historyPanel.locator("[data-history-from]").fill(savedCall.executedAt.slice(0, 10));
  await historyPanel.locator("[data-history-to]").fill(savedCall.executedAt.slice(0, 10));
  await page.waitForFunction(() => document.querySelector("[data-history-status]")?.textContent === "找到 1 条调用记录");
  await historyPanel.locator("[data-history-query]").fill("not-a-matching-call");
  await page.waitForFunction(() => document.querySelector("[data-history-status]")?.textContent === "没有符合条件的调用记录。");
  await historyPanel.locator("[data-history-query]").fill("Ada");
  await page.waitForFunction(() => document.querySelector("[data-history-status]")?.textContent === "找到 1 条调用记录");
  const replayButton = historyPanel.locator("[data-history-replay]").first();
  await replayButton.waitFor({ state: "visible" });
  await replayButton.click();
  assert.equal(await detail.locator('[data-field="name"]').inputValue(), "Ada", "重放操作从历史记录载入原始参数");
  await detail.locator('[data-field="name"]').fill("Grace");
  const replayPromise = page.waitForResponse((response) => response.url().includes("/api/tool-catalog/tool-call-history-smoke/greet/call"));
  await callButton.click();
  const replayResponse = await replayPromise;
  assert.ok(replayResponse.ok(), `修改参数后的重放返回 HTTP ${replayResponse.status()}`);
  const replay = await replayResponse.json();
  assert.deepEqual(replay.request.params.arguments, { name: "Grace", tone: "professional", excited: true });
  assert.equal(replay.result.structuredContent.greeting, "Good day, Grace!", "重放结果使用修改后的参数");
  await page.waitForFunction(() => document.querySelector("#tool-catalog-detail [data-call-content]")?.textContent?.includes("Good day, Grace!"));

  const historyAfterReplay = await request("/api/tool-call-history?serverId=tool-call-history-smoke&toolName=greet");
  assert.equal(historyAfterReplay.calls.length, 2, "参数修改后的调用作为新记录保存");
  assert.equal(historyAfterReplay.calls[0].arguments.name, "Grace");
  assert.equal(historyAfterReplay.calls[1].arguments.name, "Ada");
  await page.waitForFunction(() => document.querySelector("[data-history-status]")?.textContent === "找到 1 条调用记录");
  assert.equal(await historyPanel.locator("[data-history-entry]").count(), 1, "当前筛选仍显示原始 Ada 记录；新结果已在调用结果区展示");
  console.log("工具调用历史冒烟测试通过：已连接本地 MCP 服务器，查看并筛选真实调用记录，载入参数、修改后重放，并验证新结果和历史记录。");
} finally {
  await browser?.close().catch(() => {});
  if (child.exitCode === null) {
    await request("/api/playground/disconnect/tool-call-history-smoke", {}).catch(() => {});
    signalProcessTree(child, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree(child, "SIGKILL");
  }
  if (previousTmpDirectory === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previousTmpDirectory;
  await rm(workDirectory, { recursive: true, force: true });
  await rmdir(scratchRoot).catch(() => {});
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`应用提前退出：\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* HTTP listener is still starting. */ }
    await delay(200);
  }
  throw new Error(`应用未能启动：\n${appOutput}`);
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("无法为冒烟测试选择本地端口");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
