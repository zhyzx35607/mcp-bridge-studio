import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/tool_media_results/server.mjs");
const scratchRoot = resolve(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "tool-call-history-smoke-"));
const previousTmpDirectory = process.env.TMPDIR;
process.env.TMPDIR = workDirectory;
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const { chromium } = await import("playwright");
const app = spawn(process.execPath, ["--import", "tsx", resolve(projectRoot, "src/server.ts")], {
  cwd: workDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
app.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
app.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
let browser;

async function request(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${path} 返回 HTTP ${response.status}：${JSON.stringify(payload)}`);
  return payload;
}

try {
  await waitForApp();
  const serverId = "tool-call-history-smoke";
  const profile = {
    id: serverId,
    name: "工具调用历史示例",
    transport: "stdio",
    command: process.execPath,
    args: [exampleServer],
    cwd: projectRoot,
  };
  const connected = await request("/api/playground/connect", { profile });
  assert.equal(connected.state?.connected, true, "本地 stdio MCP 示例服务器已连接");
  const catalog = await request("/api/tool-catalog");
  assert.ok(catalog.tools.some((tool) => tool.serverId === serverId && tool.name === "show_media_gallery"));
  assert.ok(catalog.tools.some((tool) => tool.serverId === serverId && tool.name === "get_text_note"));

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto(baseUrl);
  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });

  await selectTool(page, "show_media_gallery");
  const detail = page.locator("#tool-catalog-detail");
  const caption = "由历史记录重载的媒体说明。";
  await detail.locator('[data-field="caption"]').fill(caption);
  const galleryCall = await callTool(page, serverId, "show_media_gallery");
  assert.deepEqual(galleryCall.request.params.arguments, { caption });
  assert.deepEqual(galleryCall.result.content.map((item) => item.type), ["text", "image", "text", "audio"]);

  await selectTool(page, "get_text_note");
  const noteCall = await callTool(page, serverId, "get_text_note");
  assert.equal(noteCall.result.content[0].text, "纯文字工具结果仍可按普通 MCP 文本内容查看。");

  const historyBeforeReplay = await request(`/api/tool-call-history?serverId=${serverId}`);
  assert.equal(historyBeforeReplay.calls.length, 2, "两次真实工具调用均已保存");
  const savedCall = historyBeforeReplay.calls.find((call) => call.toolName === "show_media_gallery");
  const savedNoteCall = historyBeforeReplay.calls.find((call) => call.toolName === "get_text_note");
  assert.ok(savedCall, "历史中包含带参数的媒体工具调用");
  assert.ok(savedNoteCall, "历史中包含纯文字工具调用");
  assert.deepEqual(savedCall.arguments, { caption });
  assert.equal(savedCall.status, "success", "成功状态已保存到历史记录");
  assert.deepEqual(savedCall.result, galleryCall.result, "历史保留真实 MCP 返回结果");
  assert.ok(Number.isFinite(Date.parse(savedCall.executedAt)), "历史记录保留调用时间");

  const search = new URLSearchParams({
    server: "工具调用历史示例",
    tool: "show_media_gallery",
    q: "由历史记录重载的媒体说明",
  });
  const searchedHistory = await request(`/api/call-history-search?${search}`);
  assert.equal(searchedHistory.calls.length, 1, "服务器、工具和参数关键词共同筛选出一条真实调用");
  assert.equal(searchedHistory.calls[0].id, savedCall.id);
  assert.equal(searchedHistory.calls[0].argumentsSummary.includes(caption), true, "搜索结果提供参数摘要");
  assert.ok(searchedHistory.calls[0].resultSummary.includes(caption), "搜索结果提供 MCP 返回摘要");

  const pinResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/result-pinboard/${savedNoteCall.id}`) && response.request().method() === "POST");
  await page.locator("#tool-catalog-detail").getByRole("button", { name: "固定到工作台" }).click();
  const pinResponse = await pinResponsePromise;
  assert.ok(pinResponse.ok(), `固定真实工具结果返回 HTTP ${pinResponse.status()}`);
  const pinned = await pinResponse.json();
  assert.equal(pinned.pin.call.id, savedNoteCall.id, "固定项关联刚才的真实工具调用记录");
  assert.equal(pinned.pin.call.toolName, "get_text_note");
  assert.ok(pinned.pin.summary.includes("纯文字工具结果"), "固定项保存结果摘要");
  const pinboardBeforeReplay = await request("/api/result-pinboard");
  assert.equal(pinboardBeforeReplay.pins.length, 1, "结果工作台已持久化固定项");

  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator("#result-pinboard-tab").click();
  await page.locator("#result-pinboard-view").waitFor({ state: "visible" });
  const pinEntry = page.locator(`[data-pin-entry][data-pin-id="${savedNoteCall.id}"]`);
  await pinEntry.waitFor({ state: "visible" });
  assert.ok((await pinEntry.innerText()).includes("get_text_note"), "工作台展示工具名称");
  assert.ok((await pinEntry.innerText()).includes("纯文字工具结果"), "工作台展示结果摘要");
  const pinTime = pinEntry.locator("[data-pin-time]");
  assert.ok(Number.isFinite(Date.parse(await pinTime.getAttribute("datetime"))), "工作台展示原调用时间");

  await pinEntry.locator("summary").filter({ hasText: "查看完整结果" }).click();
  const fullResult = page.locator("[data-pin-full-result]");
  await fullResult.waitFor({ state: "visible" });
  assert.ok((await fullResult.innerText()).includes("纯文字工具结果仍可按普通 MCP 文本内容查看。"),
    "从工作台打开完整结果可见真实 MCP 返回内容");

  const pinReplayResponsePromise = page.waitForResponse((response) =>
    response.url().includes(`/api/tool-catalog/${serverId}/get_text_note/call`));
  await pinEntry.getByRole("button", { name: "重新运行" }).click();
  const pinReplayResponse = await pinReplayResponsePromise;
  assert.ok(pinReplayResponse.ok(), `从固定项重新运行返回 HTTP ${pinReplayResponse.status()}`);
  const pinReplayCall = await pinReplayResponse.json();
  assert.deepEqual(pinReplayCall.request.params.arguments, savedNoteCall.arguments, "固定项重跑发送原调用参数");
  assert.equal(pinReplayCall.result.content[0].text, savedNoteCall.result.content[0].text);
  const noteHistoryAfterReplay = await request(`/api/tool-call-history?serverId=${serverId}&toolName=get_text_note`);
  assert.equal(noteHistoryAfterReplay.calls.length, 2, "固定项重跑作为新调用写入历史");
  assert.deepEqual(noteHistoryAfterReplay.calls[0].arguments, savedNoteCall.arguments);
  assert.deepEqual(noteHistoryAfterReplay.calls[0].result, pinReplayCall.result);

  await page.locator("#result-pinboard-tab").click();
  await page.locator("#result-pinboard-view").waitFor({ state: "visible" });
  await pinEntry.waitFor({ state: "visible" });
  const unpinResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/result-pinboard/${savedNoteCall.id}`) && response.request().method() === "DELETE");
  await pinEntry.getByRole("button", { name: "取消固定" }).click();
  const unpinResponse = await unpinResponsePromise;
  assert.equal(unpinResponse.status(), 204, "取消固定已写入结果工作台");
  await pinEntry.waitFor({ state: "detached" });
  assert.equal((await request("/api/result-pinboard")).pins.length, 0, "取消固定后工作台为空");

  await page.locator("#call-history-tab").click();
  await page.locator("#tool-catalog-history-view").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector("[data-global-history-status]")?.textContent === "找到 3 条调用记录");
  const globalHistory = page.locator("#tool-catalog-history-content");
  assert.equal(await globalHistory.locator("[data-history-entry]").count(), 3, "独立历史页展示三条真实调用及工作台重跑");
  await globalHistory.locator("[data-global-history-server]").selectOption(serverId);
  await page.waitForFunction(() => document.querySelector("[data-global-history-status]")?.textContent === "找到 3 条调用记录");
  await globalHistory.locator("[data-global-history-tool-name]").selectOption("show_media_gallery");
  await page.waitForFunction(() => document.querySelector("[data-global-history-status]")?.textContent === "找到 1 条调用记录");
  await globalHistory.locator("[data-global-history-keyword]").fill("不会匹配的历史关键词");
  await page.waitForFunction(() => document.querySelector("[data-global-history-status]")?.textContent === "还没有符合条件的调用记录。");
  await globalHistory.locator("[data-global-history-keyword]").fill(caption);
  await page.waitForFunction(() => document.querySelector("[data-global-history-status]")?.textContent === "找到 1 条调用记录");
  const historyCard = globalHistory.locator("[data-history-entry]");
  const historySummaries = historyCard.locator(".tool-call-history-value summary");
  assert.ok((await historySummaries.nth(0).innerText()).includes(caption), "搜索结果展示匹配的参数摘要");
  assert.ok((await historySummaries.nth(1).innerText()).includes(caption), "搜索结果展示匹配的结果摘要");
  assert.ok(Number.isFinite(Date.parse(await historyCard.locator("time").getAttribute("datetime"))), "搜索结果展示调用时间");

  const replayUrl = `/api/tool-catalog/${serverId}/show_media_gallery/call`;
  const replayRequests = [];
  const trackReplayRequest = (request) => {
    if (request.url().includes(replayUrl) && request.method() === "POST") replayRequests.push(request);
  };
  page.on("request", trackReplayRequest);
  await historyCard.getByRole("button", { name: "载入参数到调试表单" }).click();
  await page.waitForFunction((expectedCaption) =>
    document.querySelector('#tool-catalog-detail [data-field="caption"]')?.value === expectedCaption, caption);
  assert.equal(await page.locator('#tool-catalog-detail [data-field="caption"]').inputValue(), caption,
    "打开历史记录会将原参数填回工具表单");
  assert.ok((await page.locator("#tool-catalog-notice").innerText()).includes("参数来源：调用记录"),
    "工具表单明确展示历史参数来源");
  await page.waitForTimeout(250);
  assert.equal(replayRequests.length, 0, "带入历史参数只填充表单，不会自动发起真实调用");
  const historyBeforeConfirmedReplay = await request(`/api/tool-call-history?serverId=${serverId}&toolName=show_media_gallery`);
  assert.equal(historyBeforeConfirmedReplay.calls.length, 1, "用户确认前历史数量保持不变");

  const replayResponsePromise = page.waitForResponse((response) => response.url().includes(replayUrl));
  await page.locator("#tool-catalog-detail .tool-catalog-input-form").getByRole("button", { name: "运行工具" }).click();
  const replayResponse = await replayResponsePromise;
  assert.ok(replayResponse.ok(), `历史条目重新运行返回 HTTP ${replayResponse.status()}`);
  const replayCall = await replayResponse.json();
  assert.deepEqual(replayCall.request.params.arguments, savedCall.arguments, "历史条目直接重跑时发送了原参数");
  page.off("request", trackReplayRequest);
  assert.equal(replayRequests.length, 1, "点击运行工具后才发起真实 MCP 调用");
  assert.deepEqual(replayCall.result.content.map((item) => item.type), ["text", "image", "text", "audio"]);
  await page.waitForFunction((expectedCaption) =>
    document.querySelector("#tool-catalog-detail [data-call-content]")?.textContent?.includes(expectedCaption), caption);
  const historyAfterReplay = await request(`/api/tool-call-history?serverId=${serverId}&toolName=show_media_gallery`);
  assert.equal(historyAfterReplay.calls.length, 2, "再次调用作为一条新的历史记录保存");
  assert.deepEqual(historyAfterReplay.calls[0].arguments, savedCall.arguments);
  assert.equal(historyAfterReplay.calls[0].status, "success");
  assert.deepEqual(historyAfterReplay.calls[0].result, replayCall.result, "新历史记录保存了重跑返回结果");
  console.log("调用历史冒烟通过：连接真实 stdio MCP 服务，搜索历史、确认后重跑，并验证结果工作台。");
} finally {
  await browser?.close().catch(() => {});
  if (app.exitCode === null) {
    await request("/api/playground/disconnect/tool-call-history-smoke", {}).catch(() => {});
    signalProcessTree(app, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => app.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree(app, "SIGKILL");
  }
  if (previousTmpDirectory === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previousTmpDirectory;
  await rm(workDirectory, { recursive: true, force: true });
  await rmdir(scratchRoot).catch(() => {});
}

async function selectTool(page, name) {
  await page.locator("#tool-catalog-search").fill(name);
  await page.locator(".tool-catalog-item-main").filter({ hasText: name }).click();
}

async function callTool(page, serverId, name) {
  const responsePromise = page.waitForResponse((response) => response.url().includes(`/api/tool-catalog/${serverId}/${name}/call`));
  await page.locator("#tool-catalog-detail .tool-catalog-run-actions button[type=submit]").click();
  const response = await responsePromise;
  assert.ok(response.ok(), `真实 MCP 工具 ${name} 返回 HTTP ${response.status()}`);
  return response.json();
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (app.exitCode !== null) throw new Error(`应用提前退出：\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* 应用仍在启动。 */ }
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

function signalProcessTree(target, signal) {
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* 进程组可能已退出。 */ }
  }
}
