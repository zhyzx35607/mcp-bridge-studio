import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appEntry = resolve(projectRoot, "src/server.ts");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
const temporaryRoot = process.env.TMPDIR || tmpdir();
const workDirectory = await mkdtemp(resolve(temporaryRoot, "prompt-resource-browser-smoke-"));

let app;
let browser;
let baseUrl;
const browserErrors = { console: [], expectedHttpErrors: [], page: [], server: [], expectedServerFailures: [], responseBodies: [] };

function startApp() {
  const child = spawn(process.execPath, ["--import", tsxLoader, appEntry], {
    cwd: workDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: "0" },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { child.output += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { child.output += chunk; });
  return child;
}

function monitorPage(page) {
  page.on("console", (message) => {
    if (message.type() === "error") {
      const errors = message.text() === "Failed to load resource: the server responded with a status of 502 (Bad Gateway)"
        ? browserErrors.expectedHttpErrors
        : browserErrors.console;
      errors.push(`${page.url()}: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => browserErrors.page.push(`${page.url()}: ${error.message}`));
  page.on("response", (response) => {
    if (response.status() >= 500) {
      const errors = response.status() === 502 && new URL(response.url()).pathname === "/api/resource-browser/read"
        ? browserErrors.expectedServerFailures
        : browserErrors.server;
      const index = errors.push(`${response.status()} ${response.url()}`) - 1;
      browserErrors.responseBodies.push(response.text()
        .then((body) => { errors[index] += `: ${body}`; })
        .catch(() => { errors[index] += ": 响应体不可读取"; }));
    }
  });
}

try {
  const { chromium } = await import("playwright");
  app = startApp();
  await waitForApp(app);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  context.on("page", monitorPage);
  const page = await context.newPage();
  await page.goto(baseUrl);

  await page.locator("#example-profile").click();
  await page.locator("#profile-cwd").fill(projectRoot);
  const savePromise = page.waitForResponse((response) => response.url().endsWith("/api/connections") && response.request().method() === "POST");
  await page.locator("#save-profile").click();
  const saveResponse = await savePromise;
  assert.equal(saveResponse.status(), 200, "工作台保存本地提示词/资源 MCP 连接");
  const savedConnection = (await saveResponse.json()).connection;
  assert.ok(savedConnection?.id, "保存连接获得可浏览的服务 ID");

  const savedConnectionCard = page.locator(`.saved-connection-row[data-connection-id="${savedConnection.id}"]`);
  const resourceNavigation = page.waitForURL(/\/resource-browser\//);
  await savedConnectionCard.locator(".saved-connection-resources").click();
  await resourceNavigation;
  await page.waitForFunction(() => document.querySelector("#catalog-status")?.textContent.includes("已发现"), undefined, { timeout: 15_000 });
  assert.equal(new URL(page.url()).searchParams.get("serverId"), savedConnection.id, "资源浏览器由常用连接卡片打开并保留服务 ID");
  const referenceResource = page.locator('.resource-item[data-resource-uri="example://prompt-workbench/reference-note"]');
  await referenceResource.waitFor({ state: "visible", timeout: 15_000 });
  await referenceResource.click();
  await page.locator("#resource-content .resource-document").getByText("会后邮件建议", { exact: false }).waitFor();
  assert.equal(await page.locator("#resource-uri").textContent(), "example://prompt-workbench/reference-note", "资源浏览器选中了示例服务器的资源");
  assert.equal(await page.locator("#resource-content .resource-mime").getAttribute("data-mime"), "text/plain", "资源预览显示服务器返回的 MIME 类型");

  const emptyResource = page.locator('.resource-item[data-resource-uri="example://prompt-workbench/empty-result"]');
  await emptyResource.click();
  await page.locator("#resource-content .unsupported").getByText("服务器返回了空资源。", { exact: true }).waitFor();
  assert.equal(await page.locator("#resource-status").textContent(), "读取完成，部分内容暂不支持预览，可下载原始文件。", "空 MCP 资源结果显示明确反馈");

  const failingResource = page.locator('.resource-item[data-resource-uri="example://prompt-workbench/read-failure"]');
  const failedReadPromise = page.waitForResponse((response) => response.url().endsWith("/api/resource-browser/read") && response.status() === 502);
  await failingResource.click();
  const failedRead = await failedReadPromise;
  const failedReadMessage = "资源读取失败：MCP error -32603: 示例资源读取失败";
  assert.deepEqual(await failedRead.json(), { error: failedReadMessage }, "读取失败由真实 MCP 服务器返回并映射为明确错误");
  await page.locator("#resource-status").getByText(failedReadMessage, { exact: true }).waitFor();
  assert.ok(await page.locator("#resource-status").evaluate((element) => element.classList.contains("error")), "读取失败状态使用错误样式");
  assert.equal(await page.locator("#resource-content").textContent(), "", "读取失败时不保留上一个资源的预览内容");

  await page.goto(baseUrl);
  const promptNavigation = page.waitForFunction(() => document.querySelector("#tab-prompts")?.classList.contains("active"));
  await page.locator(`.saved-connection-row[data-connection-id="${savedConnection.id}"] .saved-connection-prompts`).click();
  await promptNavigation;
  await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent === "已连接", undefined, { timeout: 15_000 });
  assert.equal(await page.locator("#prompt-count").textContent(), "3", "从常用连接卡片打开的提示词列表发现三个模板");
  const meetingPrompt = page.locator(".tool-item").filter({ hasText: "meeting_follow_up" });
  await meetingPrompt.waitFor({ state: "visible" });
  await meetingPrompt.click();
  const recipient = page.locator('input[name="recipient"]');
  const meetingNotes = page.locator('input[name="meeting_notes"]');
  const tone = page.locator('input[name="tone"]');
  assert.equal(await recipient.evaluate((input) => input.required), true, "收件人参数标记为必填");
  assert.equal(await meetingNotes.evaluate((input) => input.required), true, "会议记录参数标记为必填");
  assert.equal(await tone.evaluate((input) => input.required), false, "语气参数标记为可选");
  await recipient.fill("林然");
  await meetingNotes.fill("发布标记：周五上线 v2.4");
  await tone.fill("正式");
  const promptResponsePromise = page.waitForResponse((response) => response.url().endsWith("/api/prompt-templates/meeting_follow_up/get") && response.request().method() === "POST");
  await page.getByRole("button", { name: "生成对话" }).click();
  const promptResponse = await promptResponsePromise;
  assert.equal(promptResponse.status(), 200, "带参数的 prompts/get 调用成功");
  const result = (await promptResponse.json()).result;
  assert.ok(result.messages[0].content.text.includes("林然") && result.messages[0].content.text.includes("周五上线 v2.4"), "真实 MCP 响应包含提交的参数");
  assert.equal(await page.locator(".prompt-message").count(), 2, "工作台展示服务器返回的两条提示词消息");

  await Promise.all(browserErrors.responseBodies);
  assert.deepEqual(browserErrors.server, [], `HTTP 5xx：${browserErrors.server.join("; ")}\n${app.output}`);
  assert.equal(browserErrors.expectedServerFailures.length, 1, `仅出现断言覆盖的资源读取失败：${browserErrors.expectedServerFailures.join("; ")}`);
  assert.match(browserErrors.expectedServerFailures[0], /502 .*\/api\/resource-browser\/read: \{"error":"资源读取失败：MCP error -32603: 示例资源读取失败"\}/);
  assert.equal(browserErrors.expectedHttpErrors.length, 1, `仅出现断言覆盖的 HTTP 502 浏览器提示：${browserErrors.expectedHttpErrors.join("; ")}`);
  assert.deepEqual(browserErrors.console, [], `浏览器 console error：${browserErrors.console.join("; ")}`);
  assert.deepEqual(browserErrors.page, [], `浏览器 pageerror：${browserErrors.page.join("; ")}`);
  console.log("提示词/资源浏览器 smoke 通过：真实 MCP 连接、资源预览、空结果与读取失败反馈、提示词调用及进程清理均正常。");
} finally {
  await browser?.close().catch(() => {});
  await stopApp(app);
  await rm(workDirectory, { recursive: true, force: true });
}

async function waitForApp(child) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`工作台提前退出（${processState(child)}）：\n${child.output}`);
    }
    const address = child.output.match(/MCP Connection Playground: http:\/\/127\.0\.0\.1:(\d+)/);
    if (address) {
      baseUrl = `http://127.0.0.1:${address[1]}`;
      try {
        const response = await fetch(`${baseUrl}/api/playground/state`, { signal: AbortSignal.timeout(1_000) });
        if (response.ok) return;
      } catch { /* 工作台正在启动。 */ }
    }
    await delay(200);
  }
  throw new Error(`工作台在 60 秒内未能启动（${processState(child)}）：\n${child.output}`);
}

function processState(child) {
  if (child.signalCode !== null) return `信号 ${child.signalCode}`;
  if (child.exitCode !== null) return `退出码 ${child.exitCode}`;
  return "仍在运行";
}

async function stopApp(child) {
  if (!child) return;
  if (baseUrl) await fetch(`${baseUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
  signalProcessTree(child, "SIGTERM");
  if (!await waitForProcessTreeExit(child, 2_500)) {
    signalProcessTree(child, "SIGKILL");
    if (!await waitForProcessTreeExit(child, 1_500)) {
      throw new Error(`工作台进程组未能退出（${processState(child)}）：\n${child.output}`);
    }
  }
}

async function waitForProcessTreeExit(child, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const childRunning = child.exitCode === null && child.signalCode === null;
    if (!childRunning && !processGroupExists(child)) return true;
    await delay(50);
  }
  return child.exitCode !== null || child.signalCode !== null
    ? !processGroupExists(child)
    : false;
}

function processGroupExists(child) {
  if (process.platform === "win32" || child.pid === undefined) return false;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    if (error?.code === "EPERM") return true;
    throw error;
  }
}

function signalProcessTree(child, signal) {
  if (process.platform === "win32") child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (child.pid !== undefined) {
    try { process.kill(-child.pid, signal); }
    catch (error) { if (error?.code !== "ESRCH") throw error; }
  }
}
