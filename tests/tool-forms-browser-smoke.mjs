import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = resolve(projectRoot, "examples/tool-forms-server.mjs");
const serverId = "tool-forms-browser-smoke";
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const scratchRoot = resolve(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "tool-forms-browser-smoke-"));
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
    id: serverId,
    name: "工具表单示例",
    transport: "stdio",
    command: process.execPath,
    args: [serverPath],
    cwd: projectRoot,
  };
  const connected = await request("/api/playground/connect", { profile });
  assert.equal(connected.state?.connected, true, "本地 stdio MCP 示例服务器已连接");
  const catalog = await request("/api/tool-catalog");
  assert.ok(catalog.tools.some((tool) => tool.serverId === serverId && tool.name === "echo_schema"), "工具目录发现 echo_schema");

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const browserErrors = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => {
    // HTTP failures are validated against their exact URLs and statuses below.
    const expectedHttpFailure = /^Failed to load resource: the server responded with a status of (501|502) \(/.test(message.text());
    if (message.type() === "error" && !message.text().includes("tool-chains.css") && !expectedHttpFailure) {
      browserErrors.push(message.text());
    }
  });
  const failedResponses = [];
  const expectedToolCallUrl = `${baseUrl}/api/tool-catalog/${serverId}/echo_schema/call`;
  page.on("response", (response) => {
    const knownExistingFailure = (response.url().endsWith("/api/prompt-templates") && response.status() === 501)
      || (response.url().endsWith("/tool-chains.css") && response.status() === 404);
    const expectedToolError = response.url() === expectedToolCallUrl && response.status() === 502;
    if (response.status() >= 400 && !knownExistingFailure && !expectedToolError) {
      failedResponses.push(`${response.status()} ${response.url()}`);
    }
  });
  await page.goto(baseUrl);
  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator("#tool-catalog-search").fill("echo_schema");
  await page.locator(".tool-catalog-item-main").filter({ hasText: "echo_schema" }).click();

  const form = page.locator(".tool-catalog-input-form");
  await form.waitFor({ state: "visible" });
  const field = (path) => form.locator(`[data-field="${path}"]`);
  assert.equal(await field("text").getAttribute("type"), "text", "字符串字段显示文本输入框");
  assert.equal(await field("count").getAttribute("type"), "number", "整数显示数字输入框");
  assert.equal(await field("enabled").getAttribute("type"), "checkbox", "布尔值显示复选框");
  assert.equal(await field("mode").evaluate((element) => element.tagName), "SELECT", "枚举显示选项列表");

  await field("text").fill("表单参数");
  await field("count").fill("7");
  await field("enabled").check();
  await field("mode").selectOption("完整");
  await form.locator('[data-array-add="labels"]').click();
  await field("labels.0").fill("alpha");
  await form.locator('[data-array-add="labels"]').click();
  await field("labels.1").fill("beta");
  await field("nested.region").fill("华东");
  await field("nested.weight").fill("1.25");

  const expectedArguments = {
    text: "表单参数",
    count: 7,
    enabled: true,
    mode: "完整",
    labels: ["alpha", "beta"],
    nested: { region: "华东", weight: 1.25 },
  };
  const callResponsePromise = page.waitForResponse((response) => response.url().includes(`/api/tool-catalog/${serverId}/echo_schema/call`));
  await form.locator("button[type=submit]").click();
  const callResponse = await callResponsePromise;
  assert.ok(callResponse.ok(), `真实 MCP 表单调用返回 HTTP ${callResponse.status()}`);
  const call = await callResponse.json();
  assert.deepEqual(JSON.parse(callResponse.request().postData()).arguments, expectedArguments, "表单将复杂字段序列化为正确的 MCP arguments");
  assert.deepEqual(call.result.structuredContent.received, expectedArguments, "MCP 服务器返回相同的结构化参数");
  await page.locator("[data-call-content]").getByText("已收到表单参数。").waitFor();
  assert.match(await page.locator("[data-raw-result]").textContent(), /\"labels\": \[/, "结果区域保留结构化 JSON");

  await saveWithPrompt(page, form.locator("[data-save-tool-preset]"), "日报目录");
  await page.locator('[data-tool-preset-select] option').filter({ hasText: "日报目录" }).waitFor({ state: "attached" });
  await field("text").fill("刷新前临时值");
  await field("count").fill("99");
  await page.reload();
  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator("#tool-catalog-search").fill("echo_schema");
  await page.locator(".tool-catalog-item-main").filter({ hasText: "echo_schema" }).click();

  const reopenedForm = page.locator(".tool-catalog-input-form");
  const presetSelect = reopenedForm.locator("[data-tool-preset-select]");
  await presetSelect.locator("option").filter({ hasText: "日报目录" }).waitFor({ state: "attached" });
  await presetSelect.selectOption({ label: "日报目录" });
  await reopenedForm.locator("[data-apply-tool-preset]").click();
  await page.waitForFunction(() => document.querySelector('.tool-catalog-input-form [data-field="text"]')?.value === "表单参数");
  assert.equal(await reopenedForm.locator('[data-field="count"]').inputValue(), "7", "重开页面后预设恢复数字字段");
  assert.equal(await reopenedForm.locator('[data-field="enabled"]').isChecked(), true, "重开页面后预设恢复布尔字段");
  assert.equal(await reopenedForm.locator('[data-field="mode"]').inputValue(), "完整", "重开页面后预设恢复枚举字段");
  assert.equal(await reopenedForm.locator('[data-field="labels.1"]').inputValue(), "beta", "重开页面后预设恢复数组项");
  assert.equal(await reopenedForm.locator('[data-field="nested.weight"]').inputValue(), "1.25", "重开页面后预设恢复嵌套数字");

  const presetCallPromise = page.waitForResponse((response) => response.url() === expectedToolCallUrl);
  await reopenedForm.locator("button[type=submit]").click();
  const presetCallResponse = await presetCallPromise;
  assert.ok(presetCallResponse.ok(), `预设参数通过真实 MCP 表单调用返回 HTTP ${presetCallResponse.status()}`);
  const presetCall = await presetCallResponse.json();
  assert.deepEqual(JSON.parse(presetCallResponse.request().postData()).arguments, expectedArguments, "预设应用后仍由现有调用入口提交参数");
  assert.deepEqual(presetCall.result.structuredContent.received, expectedArguments, "真实 MCP 工具收到预设中的多字段参数");

  await page.locator("#call-history-tab").click();
  await page.locator("#tool-catalog-history-view").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector("[data-global-history-status]")?.textContent.includes("调用记录"));
  const historyCard = page.locator("[data-global-history-list] [data-history-entry]").filter({ hasText: "echo_schema" }).first();
  await saveWithPrompt(page, historyCard.locator("[data-save-history-preset]"), "生产项目");
  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-search").fill("echo_schema");
  await page.locator(".tool-catalog-item-main").filter({ hasText: "echo_schema" }).click();
  const historyPreset = page.locator(".tool-catalog-input-form [data-tool-preset-select]");
  await historyPreset.locator("option").filter({ hasText: "生产项目" }).waitFor({ state: "attached" });
  await historyPreset.selectOption({ label: "生产项目" });
  await page.locator(".tool-catalog-input-form [data-apply-tool-preset]").click();
  await page.waitForFunction(() => document.querySelector('.tool-catalog-input-form [data-field="text"]')?.value === "表单参数");
  await saveWithPrompt(page, page.locator(".tool-catalog-input-form [data-rename-tool-preset]"), "生产项目重命名");
  await page.locator('.tool-catalog-input-form [data-tool-preset-select] option').filter({ hasText: "生产项目重命名" }).waitFor({ state: "attached" });
  const deleteConfirmation = page.waitForEvent("dialog");
  const deleteClick = page.locator(".tool-catalog-input-form [data-delete-tool-preset]").click();
  const confirmationDialog = await deleteConfirmation;
  assert.equal(confirmationDialog.type(), "confirm", "删除预设前显示确认提示");
  await confirmationDialog.accept();
  await deleteClick;
  await page.locator('.tool-catalog-input-form [data-tool-preset-select] option').filter({ hasText: "生产项目重命名" }).waitFor({ state: "detached" });

  const savedPresets = await request(`/api/tool-form-presets?serverId=${encodeURIComponent(serverId)}&toolName=echo_schema`);
  assert.deepEqual(savedPresets.presets.map((preset) => preset.name), ["日报目录"], "历史另存和重命名预设可用，删除后仅保留未删除预设");
  assert.deepEqual(savedPresets.presets[0].arguments, expectedArguments, "预设保存完整保留历史参数");
  assert.deepEqual((await request(`/api/tool-form-presets?serverId=${serverId}&toolName=another_tool`)).presets, [], "预设按工具隔离");
  assert.deepEqual((await request(`/api/tool-form-presets?serverId=another_server&toolName=echo_schema`)).presets, [], "预设按服务器隔离");

  await field("text").fill("临时修改");
  await field("count").fill("99");
  await form.locator("[data-load-last-arguments]").click();
  await page.waitForFunction(() => document.querySelector('.tool-catalog-input-form [data-field="text"]')?.value === "表单参数");
  assert.equal(await field("count").inputValue(), "7", "载入上次参数恢复数字字段");
  assert.equal(await field("enabled").isChecked(), true, "载入上次参数恢复布尔字段");
  assert.equal(await field("mode").inputValue(), "完整", "载入上次参数恢复枚举字段");
  assert.equal(await field("labels.1").inputValue(), "beta", "载入上次参数恢复数组项");
  assert.equal(await field("nested.weight").inputValue(), "1.25", "载入上次参数恢复嵌套数字");

  await form.locator("[data-clear-arguments]").click();
  assert.equal(await field("text").inputValue(), "", "清空操作清除文本");
  assert.equal(await field("count").inputValue(), "", "清空操作清除数字");
  assert.equal(await field("enabled").isChecked(), false, "清空操作取消布尔值");
  assert.equal(await field("nested.region").inputValue(), "", "清空操作清除嵌套对象字段");
  assert.equal(await form.locator("[data-field^=\"labels.\"]").count(), 0, "清空操作移除数组项");

  await field("text").fill("__tool_forms_error__");
  await field("count").fill("2");
  await field("mode").selectOption("快速");
  await form.locator('[data-array-add="labels"]').click();
  await field("labels.0").fill("error-case");
  await field("nested.region").fill("华北");
  await field("nested.weight").fill("2");
  const errorResponsePromise = page.waitForResponse((response) => response.url().includes(`/api/tool-catalog/${serverId}/echo_schema/call`));
  await form.locator("button[type=submit]").click();
  const errorResponse = await errorResponsePromise;
  assert.equal(errorResponse.status(), 502, "示例 MCP 工具的明确错误通过调用 API 返回");
  await page.waitForFunction(() => document.querySelector("[data-call-content]")?.textContent.includes("示例工具已按请求触发调用错误"));
  assert.match(await page.locator("[data-call-content]").textContent(), /示例工具已按请求触发调用错误/);
  assert.deepEqual(browserErrors, [], `浏览器 JavaScript 控制台错误：${browserErrors.join("；")}`);
  assert.deepEqual(failedResponses, [], `出现意外失败的 HTTP 请求：${failedResponses.join("；")}`);
  await page.locator("#parameter-presets-tab").click();
  await page.locator("#parameter-presets-view").waitFor({ state: "visible" });
  const globalPreset = page.locator(".parameter-preset-card").filter({ hasText: "日报目录" });
  await globalPreset.waitFor({ state: "visible" });
  assert.match(await globalPreset.locator(".parameter-preset-arguments pre").textContent(), /\"text\": \"表单参数\"/, "全局参数预设入口显示已保存参数");
  await globalPreset.getByRole("button", { name: "载入工具表单" }).click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector('.tool-catalog-input-form [data-field="text"]')?.value === "表单参数");
  console.log("工具参数表单浏览器冒烟通过：真实 stdio MCP 调用、复杂参数、预设保存与重载应用、历史另存、重命名删除、上次参数载入、清空及错误展示均已验证。");
} finally {
  await browser?.close().catch(() => {});
  if (child.exitCode === null) {
    await request(`/api/playground/disconnect/${serverId}`, {}).catch(() => {});
    signalProcessTree(child, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree(child, "SIGKILL");
  }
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

async function saveWithPrompt(page, button, name) {
  const dialogPromise = page.waitForEvent("dialog");
  const clickPromise = button.click();
  const dialog = await dialogPromise;
  assert.equal(dialog.type(), "prompt", "保存或重命名操作显示名称输入框");
  await dialog.accept(name);
  await clickPromise;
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
