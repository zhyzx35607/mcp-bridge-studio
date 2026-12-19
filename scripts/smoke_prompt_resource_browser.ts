import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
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
const artifactDirectory = process.env.PROMPT_RESOURCE_BROWSER_ARTIFACT_DIR?.trim();
const expectedReadFailureConsoleMessage = "Failed to load resource: the server responded with a status of 502 (Bad Gateway)";
const expectedReadFailureUri = "example://prompt-workbench/read-failure";
const expectedEmptyResourceUri = "example://prompt-workbench/empty-result";

let app;
let browser;
let baseUrl;

function createBrowserDiagnostics() {
  return { console: [], page: [], serverFailures: [], clientConfigRequests: [] };
}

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

function monitorPage(page, diagnostics) {
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/client-config")) {
      diagnostics.clientConfigRequests.push({ method: request.method(), url: request.url() });
    }
  });
  page.on("console", (message) => {
    if (message.type() === "error") diagnostics.console.push({ url: page.url(), text: message.text() });
  });
  page.on("pageerror", (error) => diagnostics.page.push({ url: page.url(), message: error.message }));
  page.on("response", (response) => {
    if (response.status() >= 500) {
      diagnostics.serverFailures.push({
        status: response.status(),
        url: response.url(),
        method: response.request().method(),
        requestBody: response.request().postData(),
      });
    }
  });
}

function monitorContext(context, diagnostics) {
  context.on("page", (page) => monitorPage(page, diagnostics));
}

async function saveSanitizedScreenshot(page, fileName) {
  if (!artifactDirectory) return;
  await mkdir(artifactDirectory, { recursive: true });
  await page.screenshot({
    path: resolve(artifactDirectory, fileName),
    fullPage: true,
    mask: [page.locator("input"), page.locator("textarea")],
    maskColor: "#34423a",
  });
}

function assertNoBrowserErrors(diagnostics, label) {
  assert.deepEqual(diagnostics.serverFailures, [], `${label} HTTP 5xx：${JSON.stringify(diagnostics.serverFailures)}\n${app.output}`);
  assert.deepEqual(diagnostics.console, [], `${label}浏览器 console error：${JSON.stringify(diagnostics.console)}`);
  assert.deepEqual(diagnostics.page, [], `${label}浏览器 pageerror：${JSON.stringify(diagnostics.page)}`);
  assert.deepEqual(diagnostics.clientConfigRequests, [], `${label}非工具目录视图不请求客户端配置：${JSON.stringify(diagnostics.clientConfigRequests)}`);
}

try {
  const { chromium } = await import("playwright");
  app = startApp();
  await waitForApp(app);
  browser = await chromium.launch({ headless: true });
  const successDiagnostics = createBrowserDiagnostics();
  const successContext = await browser.newContext();
  monitorContext(successContext, successDiagnostics);
  const page = await successContext.newPage();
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
  await saveSanitizedScreenshot(page, "resource-list.png");
  const referenceResource = page.locator('.resource-item[data-resource-uri="example://prompt-workbench/reference-note"]');
  await referenceResource.waitFor({ state: "visible", timeout: 15_000 });
  await referenceResource.click();
  await page.locator("#resource-content .resource-document").getByText("会后邮件建议", { exact: false }).waitFor();
  assert.equal(await page.locator("#resource-uri").textContent(), "example://prompt-workbench/reference-note", "资源浏览器选中了示例服务器的资源");
  assert.equal(await page.locator("#resource-content .resource-mime").getAttribute("data-mime"), "text/plain", "资源预览显示服务器返回的 MIME 类型");
  await saveSanitizedScreenshot(page, "resource-preview.png");

  const emptyResource = page.locator(`.resource-item[data-resource-uri="${expectedEmptyResourceUri}"]`);
  const emptyReadPromise = page.waitForResponse((response) => response.url().endsWith("/api/resource-browser/read") && response.request().method() === "POST");
  await emptyResource.click();
  const emptyRead = await emptyReadPromise;
  assert.equal(emptyRead.status(), 200, "空资源读取通过本地工作台 API 成功返回");
  assert.equal(new URL(emptyRead.url()).origin, new URL(baseUrl).origin, "空资源读取请求发往本地工作台");
  assert.equal(new URL(emptyRead.url()).pathname, "/api/resource-browser/read", "空资源读取命中资源读取 API");
  assert.equal(emptyRead.request().method(), "POST", "空资源读取使用 POST 请求");
  assert.deepEqual(JSON.parse(emptyRead.request().postData() || "null"), {
    serverId: savedConnection.id,
    uri: expectedEmptyResourceUri,
  }, "空资源读取 API 收到预期的服务 ID 和资源 URI");
  const emptyReadPayload = await emptyRead.json();
  assert.equal(emptyReadPayload.uri, expectedEmptyResourceUri, "空资源响应保留原始资源 URI");
  assert.deepEqual(emptyReadPayload.result?.contents, [], "真实 MCP 响应包含空资源内容列表");
  assert.equal(await page.locator("#resource-uri").textContent(), expectedEmptyResourceUri, "页面展示已读取的空资源 URI");
  const emptyNotice = page.locator("#resource-content .unsupported");
  await emptyNotice.waitFor({ state: "visible" });
  const emptyNoticeText = await emptyNotice.textContent();
  assert.match(emptyNoticeText || "", /空|未返回/, "空资源页面明确提示没有可预览内容");
  const emptyStatus = await page.locator("#resource-status").textContent();
  assert.match(emptyStatus || "", /读取完成|资源内容为空/, "空资源读取显示完成状态");
  await saveSanitizedScreenshot(page, "resource-empty.png");
  console.log(JSON.stringify({
    smokeEvidence: "empty-resource",
    request: { method: emptyRead.request().method(), url: emptyRead.url(), body: JSON.parse(emptyRead.request().postData() || "null") },
    response: { status: emptyRead.status(), body: emptyReadPayload },
    page: { uri: expectedEmptyResourceUri, notice: emptyNoticeText, status: emptyStatus },
    screenshot: artifactDirectory ? resolve(artifactDirectory, "resource-empty.png") : null,
  }));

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
  await recipient.fill("虚构收件人-验收样例");
  await meetingNotes.fill("虚构验收事项：仅用于 CI 工作台截图");
  await tone.fill("正式");
  const promptResponsePromise = page.waitForResponse((response) => response.url().endsWith("/api/prompt-templates/meeting_follow_up/get") && response.request().method() === "POST");
  await page.getByRole("button", { name: "生成对话" }).click();
  const promptResponse = await promptResponsePromise;
  assert.equal(promptResponse.status(), 200, "带参数的 prompts/get 调用成功");
  const promptResponsePayload = await promptResponse.json();
  const promptRequestBody = promptResponse.request().postDataJSON();
  const result = promptResponsePayload.result;
  assert.ok(result.messages[0].content.text.includes("虚构收件人-验收样例") && result.messages[0].content.text.includes("虚构验收事项：仅用于 CI 工作台截图"), "真实 MCP 响应包含提交的虚构验收参数");
  await page.locator(".prompt-message").nth(1).waitFor({ state: "visible" });
  assert.equal(await page.locator(".prompt-message").count(), 2, "工作台展示服务器返回的两条提示词消息");
  await saveSanitizedScreenshot(page, "prompt-success.png");
  console.log(JSON.stringify({
    smokeEvidence: "prompt",
    request: { method: promptResponse.request().method(), url: promptResponse.url(), body: promptRequestBody },
    response: { status: promptResponse.status(), body: promptResponsePayload },
    page: { prompt: "meeting_follow_up", messages: await page.locator(".prompt-message").allTextContents() },
    screenshot: artifactDirectory ? resolve(artifactDirectory, "prompt-success.png") : null,
  }));

  await successContext.close();
  assertNoBrowserErrors(successDiagnostics, "成功流程：");

  const failureDiagnostics = createBrowserDiagnostics();
  const failureContext = await browser.newContext();
  monitorContext(failureContext, failureDiagnostics);
  const failurePage = await failureContext.newPage();
  await failurePage.goto(`${baseUrl}/resource-browser/?serverId=${encodeURIComponent(savedConnection.id)}`);
  await failurePage.waitForFunction(() => document.querySelector("#catalog-status")?.textContent.includes("已发现"), undefined, { timeout: 15_000 });
  const failureReferenceResource = failurePage.locator('.resource-item[data-resource-uri="example://prompt-workbench/reference-note"]');
  await failureReferenceResource.waitFor({ state: "visible", timeout: 15_000 });
  await failureReferenceResource.click();
  await failurePage.locator("#resource-content .resource-document").getByText("会后邮件建议", { exact: false }).waitFor();

  const failedReadPromise = failurePage.waitForResponse((response) => response.url().endsWith("/api/resource-browser/read") && response.status() === 502);
  await failurePage.locator(`.resource-item[data-resource-uri="${expectedReadFailureUri}"]`).click();
  const failedRead = await failedReadPromise;
  const failedReadMessage = "资源读取失败：MCP error -32603: 示例资源读取失败";
  assert.equal(failedRead.status(), 502, "读取失败由真实 MCP 服务器返回 HTTP 502");
  assert.equal(new URL(failedRead.url()).origin, new URL(baseUrl).origin, "读取失败请求发往本地工作台");
  assert.equal(new URL(failedRead.url()).pathname, "/api/resource-browser/read", "读取失败命中资源读取 API");
  assert.equal(new URL(failedRead.url()).search, "", "读取失败 API 请求不携带额外查询参数");
  assert.equal(failedRead.request().method(), "POST", "资源读取使用 POST 请求");
  assert.deepEqual(JSON.parse(failedRead.request().postData() || "null"), {
    serverId: savedConnection.id,
    uri: expectedReadFailureUri,
  }, "读取失败 API 收到预期的服务 ID 和资源 URI");
  assert.deepEqual(await failedRead.json(), { error: failedReadMessage }, "读取失败由真实 MCP 服务器返回并映射为明确错误");
  await failurePage.locator("#resource-status").getByText(failedReadMessage, { exact: true }).waitFor();
  assert.ok(await failurePage.locator("#resource-status").evaluate((element) => element.classList.contains("error")), "读取失败状态使用错误样式");
  assert.equal(await failurePage.locator("#resource-content").textContent(), "", "读取失败时不保留上一个资源的预览内容");
  await saveSanitizedScreenshot(failurePage, "resource-read-failure.png");

  await failureContext.close();
  assert.equal(failureDiagnostics.serverFailures.length, 1, `隔离的读取失败流程仅出现一个 HTTP 5xx：${JSON.stringify(failureDiagnostics.serverFailures)}\n${app.output}`);
  const [recordedFailure] = failureDiagnostics.serverFailures;
  assert.equal(recordedFailure.status, 502, "唯一 HTTP 5xx 为预期的 502");
  assert.equal(recordedFailure.url, failedRead.url(), "被监控的 502 与已断言的资源读取响应一致");
  assert.equal(recordedFailure.method, "POST", "被监控的 502 使用 POST 请求");
  assert.deepEqual(JSON.parse(recordedFailure.requestBody || "null"), {
    serverId: savedConnection.id,
    uri: expectedReadFailureUri,
  }, "被监控的 502 仅对应预期的资源读取请求");
  assert.deepEqual(failureDiagnostics.console, [{ url: failurePage.url(), text: expectedReadFailureConsoleMessage }], "读取失败只产生与预期 HTTP 502 对应的浏览器提示");
  assert.deepEqual(failureDiagnostics.page, [], `读取失败流程浏览器 pageerror：${JSON.stringify(failureDiagnostics.page)}`);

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
