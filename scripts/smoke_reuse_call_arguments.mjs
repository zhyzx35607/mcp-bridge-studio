import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appEntry = resolve(projectRoot, "src/server.ts");
const exampleServer = resolve(projectRoot, "examples/tool-forms-server.mjs");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
const screenshotPath = resolve(projectRoot, "docs/screenshots/reuse-call-arguments.png");
const verificationDirectory = resolve(projectRoot, "tests/artifacts/reuse-call-arguments");
const verificationLogPath = resolve(verificationDirectory, "sanitized.log");
const workDirectory = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "mcp-reuse-call-arguments-smoke-"));
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const serverName = "调用记录恢复参数烟测";
const originalArguments = {
  text: "history-original",
  count: 7,
  enabled: true,
  mode: "完整",
  labels: ["alpha", "beta"],
  nested: { region: "local", weight: 1.25 },
};
const editedArguments = {
  ...originalArguments,
  text: "history-edited",
  count: 9,
  nested: { ...originalArguments.nested, weight: 2.5 },
};

process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
const previousTmpDirectory = process.env.TMPDIR;
process.env.TMPDIR = workDirectory;
await mkdir(resolve(projectRoot, ".tmp"), { recursive: true });
await mkdir(dirname(screenshotPath), { recursive: true });
await mkdir(verificationDirectory, { recursive: true });
await rm(screenshotPath, { force: true });
await rm(verificationLogPath, { force: true });

let app;
let browser;
let serverId;
let appOutput = "";

try {
  const { chromium } = await import("playwright");
  app = spawn(process.execPath, ["--import", tsxLoader, appEntry], {
    cwd: workDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  app.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  app.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  await waitForApp();

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const consoleErrors = [];
  const pageErrors = [];
  const serverErrors = [];
  let toolCallRequests = 0;
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 500) serverErrors.push(`${response.status()} ${response.url()}`);
  });
  page.on("request", (request) => {
    if (request.url().includes("/api/tool-catalog/") && request.url().endsWith("/echo_schema/call")
      && request.method() === "POST") toolCallRequests += 1;
  });

  await page.goto(baseUrl);
  await page.locator("#profile-name").fill(serverName);
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(exampleServer);
  await page.locator("#profile-cwd").fill(projectRoot);
  const connectResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/playground/connect") && response.request().method() === "POST");
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  const connectResponse = await connectResponsePromise;
  assert.ok(connectResponse.ok(), `本地 MCP 连接返回 HTTP ${connectResponse.status()}`);
  const connection = await connectResponse.json();
  serverId = connection.state?.profileId;
  assert.ok(serverId, "真实浏览器 UI 建立本地 MCP 会话");
  await page.waitForFunction(
    () => document.querySelector("#connection-label")?.textContent?.includes("已连接"),
    undefined,
    { timeout: 60_000 },
  );

  await openEchoTool(page);
  const form = page.locator(".tool-catalog-input-form");
  await fillArguments(form, originalArguments);
  const callUrl = `${baseUrl}/api/tool-catalog/${encodeURIComponent(serverId)}/echo_schema/call`;
  const firstCallResponsePromise = page.waitForResponse((response) => response.url() === callUrl);
  await form.locator("button[type=submit]").click();
  const firstCallResponse = await firstCallResponsePromise;
  assert.ok(firstCallResponse.ok(), `首次真实 MCP 调用返回 HTTP ${firstCallResponse.status()}`);
  const firstCall = await firstCallResponse.json();
  assert.deepEqual(JSON.parse(firstCallResponse.request().postData()).arguments, originalArguments);
  assert.deepEqual(firstCall.result.structuredContent.received, originalArguments,
    "本地 MCP 服务收到首次表单参数");
  await page.locator(".tool-catalog-run-result [data-call-content]")
    .getByText("已收到表单参数。", { exact: true }).waitFor();

  const firstHistory = await request(`/api/tool-call-history?serverId=${encodeURIComponent(serverId)}&toolName=echo_schema`);
  assert.equal(firstHistory.calls.length, 1, "首次调用已写入调用记录");
  assert.deepEqual(firstHistory.calls[0].arguments, originalArguments);

  await page.locator("#call-history-tab").click();
  await page.locator("#tool-catalog-history-view").waitFor({ state: "visible" });
  await page.waitForFunction(
    () => document.querySelector("[data-global-history-status]")?.textContent?.includes("找到 1 条调用记录"),
  );
  const historyCard = page.locator("[data-global-history-list] [data-history-entry]").filter({ hasText: "echo_schema" }).first();
  await historyCard.waitFor({ state: "visible" });
  await historyCard.getByRole("button", { name: "载入参数到调试表单" }).click();
  await page.waitForFunction(
    (expectedText) => document.querySelector('#tool-catalog-detail [data-field="text"]')?.value === expectedText,
    originalArguments.text,
  );

  const restoredForm = page.locator("#tool-catalog-detail .tool-catalog-input-form");
  assert.deepEqual(await readArguments(restoredForm), originalArguments,
    "从调用记录完整恢复嵌套对象和多项数组");
  assert.ok((await page.locator("#tool-catalog-notice").innerText()).includes("参数来源：调用记录"),
    "调试表单标明参数来自调用记录");
  assert.equal(toolCallRequests, 1, "选中并恢复记录不会自动执行工具");

  await fillArguments(restoredForm, editedArguments);
  assert.deepEqual(await readArguments(restoredForm), editedArguments, "恢复后可修改普通及嵌套参数");
  const secondCallResponsePromise = page.waitForResponse((response) => response.url() === callUrl);
  await restoredForm.locator("button[type=submit]").click();
  const secondCallResponse = await secondCallResponsePromise;
  assert.ok(secondCallResponse.ok(), `第二次真实 MCP 调用返回 HTTP ${secondCallResponse.status()}`);
  const secondCall = await secondCallResponse.json();
  assert.deepEqual(JSON.parse(secondCallResponse.request().postData()).arguments, editedArguments,
    "第二次浏览器请求提交已修改参数");
  assert.deepEqual(secondCall.result.structuredContent.received, editedArguments,
    "MCP 服务实际收到第二次修改后的嵌套参数");
  assert.equal(toolCallRequests, 2, "浏览器只发起两次预期的真实工具调用");

  const finalHistory = await request(`/api/tool-call-history?serverId=${encodeURIComponent(serverId)}&toolName=echo_schema`);
  assert.equal(finalHistory.calls.length, 2, "第二次真实调用新增独立调用记录");
  assert.ok(finalHistory.calls.some((call) => isDeepStrictEqual(call.arguments, originalArguments)));
  assert.ok(finalHistory.calls.some((call) => isDeepStrictEqual(call.arguments, editedArguments)));
  await page.locator(".tool-catalog-run-result [data-call-content]")
    .getByText("已收到表单参数。", { exact: true }).waitFor();
  assert.deepEqual(consoleErrors, [], "浏览器控制台没有错误");
  assert.deepEqual(pageErrors, [], "页面没有未捕获错误");
  assert.deepEqual(serverErrors, [], "浏览器没有收到 HTTP 5xx");

  await page.evaluate(() => window.scrollTo(0, 0));
  await delay(200);
  await page.screenshot({ path: screenshotPath, fullPage: true });
  const sanitizedLog = [
    "脱敏验证结果：通过",
    "真实 Chromium 浏览器已通过界面连接本地 stdio MCP 服务。",
    "调用记录已选择；嵌套对象与数组参数已恢复，未触发自动调用。",
    "参数修改后已完成第二次实际调用；浏览器提交值、MCP 回显及新增记录一致。",
    "敏感值与原始请求/响应正文未写入此日志。",
  ].join("\n") + "\n";
  assert.doesNotMatch(sanitizedLog, /(?:Bearer\s+\S+|(?:api[_-]?key|password|secret|token)\s*[:=])/i,
    "脱敏输出不含凭据格式");
  await writeFile(verificationLogPath, sanitizedLog, "utf8");
  console.log("调用记录恢复参数浏览器烟测通过：完成本地 MCP 连接、嵌套参数恢复与修改、第二次实际调用；已保存操作截图和脱敏验证输出。");
} finally {
  await browser?.close().catch(() => {});
  if (app) {
    if (serverId) {
      await fetch(`${baseUrl}/api/playground/disconnect/${encodeURIComponent(serverId)}`, { method: "POST" }).catch(() => {});
    }
    await stopProcess(app);
  }
  if (previousTmpDirectory === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previousTmpDirectory;
  await rm(workDirectory, { recursive: true, force: true });
}

async function openEchoTool(page) {
  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator("#tool-catalog-search").fill("echo_schema");
  await page.locator(".tool-catalog-item-main").filter({ hasText: "echo_schema" }).click();
  await page.locator(".tool-catalog-input-form").waitFor({ state: "visible" });
}

async function fillArguments(form, args) {
  const field = (path) => form.locator(`[data-field="${path}"]`);
  await field("text").fill(args.text);
  await field("count").fill(String(args.count));
  if (args.enabled) await field("enabled").check();
  else await field("enabled").uncheck();
  await field("mode").selectOption(args.mode);
  const existingLabels = await form.locator('[data-field^="labels."]').count();
  for (let index = existingLabels; index < args.labels.length; index += 1) {
    await form.locator('[data-array-add="labels"]').click();
  }
  for (const [index, label] of args.labels.entries()) await field(`labels.${index}`).fill(label);
  await field("nested.region").fill(args.nested.region);
  await field("nested.weight").fill(String(args.nested.weight));
}

async function readArguments(form) {
  return {
    text: await form.locator('[data-field="text"]').inputValue(),
    count: Number(await form.locator('[data-field="count"]').inputValue()),
    enabled: await form.locator('[data-field="enabled"]').isChecked(),
    mode: await form.locator('[data-field="mode"]').inputValue(),
    labels: await form.locator('[data-field^="labels."]').evaluateAll((fields) => fields.map((field) => field.value)),
    nested: {
      region: await form.locator('[data-field="nested.region"]').inputValue(),
      weight: Number(await form.locator('[data-field="nested.weight"]').inputValue()),
    },
  };
}

async function request(path) {
  const response = await fetch(`${baseUrl}${path}`, { headers: { Accept: "application/json" } });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${path} 返回 HTTP ${response.status}`);
  return payload;
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (app.exitCode !== null || app.signalCode !== null) {
      throw new Error(`应用提前退出：\n${appOutput}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { }
    await delay(200);
  }
  throw new Error(`应用未能在 60 秒内启动：\n${appOutput}`);
}

async function stopProcess(child) {
  signalProcessTree(child, "SIGTERM");
  if (child.exitCode === null && child.signalCode === null) {
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
  }
  signalProcessTree(child, "SIGKILL");
  if (child.exitCode === null && child.signalCode === null) {
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(1_000)]);
  }
}

function signalProcessTree(child, signal) {
  if (process.platform === "win32") {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (child.pid !== undefined) {
    try { process.kill(-child.pid, signal); } catch { }
  }
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("无法为浏览器烟测选择本地端口");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
