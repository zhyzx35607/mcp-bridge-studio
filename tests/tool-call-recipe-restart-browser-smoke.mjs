import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scratchRoot = resolve(projectRoot, ".tmp");
const artifactDirectory = resolve(process.env.SMOKE_ARTIFACT_DIR || resolve(scratchRoot, "tool-call-recipe-smoke-artifacts"));
const workDirectory = await makeWorkDirectory();
const serverPath = resolve(projectRoot, "examples/tool-call-recipe/server.mjs");
const serverName = "只读文本文件示例";
const presetName = "欢迎文档";
const toolName = "read_sample_text_file";
const firstPath = "welcome.txt";
const secondPath = "notes/recipe.md";
const isToolCallRequest = (url) => {
  const pathname = new URL(url).pathname;
  return new RegExp(`^/api/tool-catalog/[^/]+/${toolName}/call$`).test(pathname);
};
const loaderPath = resolve(projectRoot, "node_modules/tsx/dist/loader.mjs");
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");

let app;
let browser;
let page;
let appOutput = "";
let failures = [];
let consoleErrors = [];
let pageErrors = [];
let serverErrors = [];
let callRequestCount = 0;
let screenshotWritten = false;
const runLog = [
  "常用工具参数预设进程重启浏览器冒烟",
  "流程：保存参数预设，重启 Studio，重新打开已保存连接，恢复预设但不调用工具，再读取第二个样例文件。",
];

try {
  await mkdir(artifactDirectory, { recursive: true });
  app = await startApp();

  const { chromium } = await import("playwright");
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1365, height: 1024 } });
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 500) serverErrors.push(`${response.status()} ${new URL(response.url()).pathname}`);
  });
  page.on("request", (request) => {
    if (isToolCallRequest(request.url())) callRequestCount += 1;
  });

  await page.goto(app.baseUrl);
  await page.locator("#profile-name").fill(serverName);
  await page.locator("#profile-transport").selectOption("stdio");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(serverPath);
  await page.locator("#profile-cwd").fill(workDirectory);
  await page.locator("#save-profile").click();
  const firstSavedConnection = page.locator(".saved-connection-row").filter({ hasText: serverName });
  await firstSavedConnection.waitFor({ state: "visible" });
  log("通过浏览器界面保存示例服务器连接。");

  await firstSavedConnection.locator(".saved-connection-open").click();
  await page.locator("#connection-hint").getByText(`已连接「${serverName}」`, { exact: false }).waitFor({ timeout: 20_000 });
  await openTool(page);
  const form = page.locator(".tool-catalog-input-form");
  const pathField = form.locator('[data-field="path"]');
  await pathField.selectOption(firstPath);
  const firstCallResponsePromise = page.waitForResponse((response) => isToolCallRequest(response.url()));
  await form.locator("button[type=submit]").click();
  const firstCallResponse = await firstCallResponsePromise;
  assert.ok(firstCallResponse.ok(), `first text read returned HTTP ${firstCallResponse.status()}`);
  const firstCall = await firstCallResponse.json();
  assert.equal(firstCall.result?.structuredContent?.path, firstPath, "the first read opens welcome.txt");
  const firstText = firstCall.result?.structuredContent?.text || "";
  assert.match(firstText, /欢迎使用 MCP 可复用工具调用模板示例/);
  assert.equal(callRequestCount, 1, "the first explicit run sends exactly one tool-call request");
  assert.deepEqual(await readExecutions(), [firstPath], "the first explicit run records one file read");
  log(`首次调用读取 welcome.txt，返回内容为：${firstText.trim()}`);

  const promptPromise = page.waitForEvent("dialog");
  const saveClick = form.locator("[data-save-tool-preset]").click();
  const prompt = await promptPromise;
  assert.equal(prompt.type(), "prompt", "saving a tool parameter preset opens the browser prompt");
  await prompt.accept(presetName);
  await saveClick;
  await form.locator("[data-tool-preset-select] option").filter({ hasText: presetName }).waitFor({ state: "attached" });
  log("将 welcome.txt 路径保存为工具参数预设。");

  await stopApp(app);
  app = undefined;
  log("停止 Studio，准备验证真实进程重启后的恢复。");

  app = await startApp();
  await page.goto(app.baseUrl);
  const reopenedConnection = page.locator(".saved-connection-row").filter({ hasText: serverName });
  await reopenedConnection.waitFor({ state: "visible" });
  await reopenedConnection.locator(".saved-connection-open").click();
  await page.locator("#connection-hint").getByText(`已连接「${serverName}」`, { exact: false }).waitFor({ timeout: 20_000 });
  await openTool(page);

  const reopenedForm = page.locator(".tool-catalog-input-form");
  const restoredPathField = reopenedForm.locator('[data-field="path"]');
  const presetSelect = reopenedForm.locator("[data-tool-preset-select]");
  await presetSelect.locator("option").filter({ hasText: presetName }).waitFor({ state: "attached" });
  await presetSelect.selectOption({ label: presetName });
  await reopenedForm.locator("[data-apply-tool-preset]").click();
  await page.waitForFunction(() => document.querySelector('.tool-catalog-input-form [data-field="path"]')?.value === "welcome.txt");
  assert.equal(await restoredPathField.inputValue(), firstPath, "the saved preset restores the original path after restart");
  await delay(250);
  const executionsAfterRestore = await readExecutions();
  assert.deepEqual(executionsAfterRestore, [firstPath], "applying the restored preset does not execute the tool");
  assert.equal(callRequestCount, 1, "preset application sends no additional tool-call request");
  log("重新打开已保存连接并恢复预设；调用数仍为 1，填入预设没有执行工具。");

  await restoredPathField.selectOption(secondPath);
  const secondCallResponsePromise = page.waitForResponse((response) => isToolCallRequest(response.url()));
  await reopenedForm.locator("button[type=submit]").click();
  const secondCallResponse = await secondCallResponsePromise;
  assert.ok(secondCallResponse.ok(), `second text read returned HTTP ${secondCallResponse.status()}`);
  const secondCall = await secondCallResponse.json();
  assert.equal(secondCall.result?.structuredContent?.path, secondPath, "the second read opens notes/recipe.md");
  const secondText = secondCall.result?.structuredContent?.text || "";
  assert.match(secondText, /将相对路径保存为模板参数/);
  await reopenedForm.locator(".tool-catalog-run-result").waitFor({ state: "visible" });
  assert.equal(callRequestCount, 2, "the explicit post-restart run sends the second and final tool-call request");
  const finalExecutions = await readExecutions();
  assert.deepEqual(finalExecutions, [firstPath, secondPath], "the execution log contains exactly the two expected reads in order");
  await page.addStyleTag({ content: "[data-call-snippets] { display: none !important; }" });
  await reopenedForm.locator(".tool-catalog-run-result").screenshot({ path: resolve(artifactDirectory, "browser-result.png") });
  screenshotWritten = true;
  log(`修改参数并再次运行 notes/recipe.md，返回内容为：${secondText.trim()}`);
  log("完成截图已隐藏代码示例，避免显示本机路径。");

  assert.deepEqual(consoleErrors, [], "the browser emitted no console.error messages");
  assert.deepEqual(pageErrors, [], "the browser emitted no uncaught page errors");
  assert.deepEqual(serverErrors, [], "the browser received no HTTP 5xx responses");
  log("浏览器检查通过：没有 console.error、pageerror 或 HTTP 5xx 响应。");
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
  runLog.push(`失败：${sanitize(failures.at(-1))}`);
} finally {
  await browser?.close().catch(() => {});
  if (app) {
    await stopApp(app).catch((error) => {
      failures.push(`Studio cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  let executionRows = [];
  try {
    executionRows = await readExecutionRows();
  } catch (error) {
    if (failures.length === 0) failures.push(`Could not collect the execution log: ${error instanceof Error ? error.message : String(error)}`);
  }
  const artifactExecutionRows = executionRows.map(({ timestamp, tool, path, outcome, bytesRead, errorCode }) => ({
    timestamp,
    tool,
    ...(path ? { path } : {}),
    outcome,
    ...(bytesRead === undefined ? {} : { bytesRead }),
    ...(errorCode ? { errorCode } : {}),
  }));
  await mkdir(artifactDirectory, { recursive: true });
  await writeFile(resolve(artifactDirectory, "execution-records.jsonl"), artifactExecutionRows.map((row) => JSON.stringify(row)).join("\n") + (artifactExecutionRows.length ? "\n" : ""));
  if (!screenshotWritten) await rm(resolve(artifactDirectory, "browser-result.png"), { force: true });
  const status = failures.length ? 1 : 0;
  runLog.push(`首次读取后的工具调用数：${Math.min(callRequestCount, 1)}`);
  runLog.push(`恢复预设后的工具调用数：${callRequestCount > 1 ? 1 : callRequestCount}`);
  runLog.push(`工具调用总数：${callRequestCount}`);
  runLog.push(`执行路径：${artifactExecutionRows.map((row) => row.path || "（无路径）").join(" -> ") || "无"}`);
  runLog.push(`console.error 数量：${consoleErrors.length}`);
  runLog.push(`pageerror 数量：${pageErrors.length}`);
  runLog.push(`HTTP 5xx 数量：${serverErrors.length}`);
  runLog.push(`退出码：${status}`);
  await writeFile(resolve(artifactDirectory, "validation.json"), `${JSON.stringify({
    scenario: "browser-studio-process-restart-tool-parameter-preset",
    studioRestarts: 1,
    savedConnectionReopened: failures.length === 0,
    restoredPreset: presetName,
    calls: {
      afterFirstRead: Math.min(callRequestCount, 1),
      afterPresetRestore: callRequestCount > 1 ? 1 : callRequestCount,
      total: callRequestCount,
      executionPaths: artifactExecutionRows.map((row) => row.path),
    },
    browserErrors: { consoleError: consoleErrors.length, pageError: pageErrors.length, http5xx: serverErrors.length },
    screenshot: screenshotWritten ? "browser-result.png" : null,
    executionLog: "execution-records.jsonl",
    failures: failures.map(sanitize),
    exitCode: status,
  }, null, 2)}\n`);
  await writeFile(resolve(artifactDirectory, "browser-smoke-details.log"), `${runLog.map(sanitize).join("\n")}\n`);
  await writeFile(resolve(artifactDirectory, "studio-output.log"), sanitize(appOutput));
  await writeFile(resolve(artifactDirectory, "exit-code.txt"), `${status}\n`);
  await rm(workDirectory, { recursive: true, force: true });
  process.exitCode = status;
}

if (process.exitCode === 0) {
  console.log("浏览器冒烟通过：Studio 进程重启后连接和参数预设仍可恢复；填入预设未调用工具；明确运行后按顺序完成两次读取。");
} else {
  console.error(`浏览器冒烟失败。脱敏详情见 ${artifactDirectory}/browser-smoke-details.log`);
}

async function openTool(targetPage) {
  await targetPage.locator("#tool-catalog-tab").click();
  await targetPage.locator("#tool-catalog-view").waitFor({ state: "visible" });
  const search = targetPage.locator("#tool-catalog-search");
  await search.fill(toolName);
  const item = targetPage.locator(".tool-catalog-item").filter({ hasText: toolName });
  await item.locator(".tool-catalog-item-main").click();
  await targetPage.locator(".tool-catalog-input-form").waitFor({ state: "visible" });
  await targetPage.locator('.tool-catalog-input-form [data-field="path"]').waitFor({ state: "visible" });
}

async function startApp() {
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["--import", loaderPath, resolve(projectRoot, "src/server.ts")], {
    cwd: workDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Studio exited before becoming ready: ${sanitize(appOutput)}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return { child, baseUrl };
    } catch {
      // The HTTP listener is still starting.
    }
    await delay(200);
  }
  await stopApp({ child, baseUrl }).catch(() => {});
  throw new Error(`Studio did not become ready: ${sanitize(appOutput)}`);
}

async function stopApp(target) {
  const { child, baseUrl } = target;
  await fetch(`${baseUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
  if (child.exitCode === null) signalProcessTree(child, "SIGTERM");
  await Promise.race([
    new Promise((resolveExit) => child.once("exit", resolveExit)),
    delay(2_000),
  ]);
  if (child.exitCode === null) {
    signalProcessTree(child, "SIGKILL");
    await Promise.race([
      new Promise((resolveExit) => child.once("exit", resolveExit)),
      delay(1_000),
    ]);
  }
  assert.notEqual(child.exitCode, null, "Studio process exited during cleanup");
}

function signalProcessTree(child, signal) {
  if (process.platform === "win32") child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (child.pid !== undefined) {
    try { process.kill(-child.pid, signal); } catch { /* The process group may have exited. */ }
  }
}

async function makeWorkDirectory() {
  await mkdir(scratchRoot, { recursive: true });
  return mkdtemp(resolve(scratchRoot, "tool-call-recipe-restart-smoke-"));
}

async function readExecutionRows() {
  try {
    const contents = await readFile(resolve(workDirectory, "tool-call-recipe-executions.jsonl"), "utf8");
    return contents.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

async function readExecutions() {
  const rows = await readExecutionRows();
  return rows.map((row) => row.path);
}

function log(message) {
  runLog.push(`PASS: ${message}`);
}

function sanitize(value) {
  return String(value)
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replaceAll(workDirectory, "<temporary-workdir>")
    .replaceAll(projectRoot, "<repository>")
    .replace(/127\.0\.0\.1:\d+/g, "127.0.0.1:<port>")
    .replaceAll(process.execPath, "node");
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
