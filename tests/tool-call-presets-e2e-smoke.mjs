import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/tool-forms-server.mjs");
const scratchRoot = process.env.TMPDIR || tmpdir();
const workDirectory = await mkdtemp(resolve(scratchRoot, "tool-call-presets-e2e-smoke-"));
const previousTmpDirectory = process.env.TMPDIR;
process.env.TMPDIR = workDirectory;
const serverId = "tool-call-presets-e2e-smoke";
const serverName = "工具模板真实服务器";
const secretField = "apiKey";
const secret = `模板密钥哨兵-${crypto.randomUUID()}`;
const tsxLoader = resolve(projectRoot, "node_modules/tsx/dist/loader.mjs");
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
let browser;
let executionEvidence;

function signalProcessTree(child, signal) {
  if (process.platform === "win32") {
    child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
    } catch {
      // 进程组可能已经退出。
    }
  }
}

async function stopApp(child, baseUrl) {
  if (child.exitCode !== null) return;
  await fetch(`${baseUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
  signalProcessTree(child, "SIGTERM");
  await Promise.race([
    new Promise((resolveExit) => child.once("exit", resolveExit)),
    delay(2000),
  ]);
  if (child.exitCode === null) {
    signalProcessTree(child, "SIGKILL");
    await Promise.race([
      new Promise((resolveExit) => child.once("exit", resolveExit)),
      delay(1000),
    ]);
  }
  assert.notEqual(child.exitCode, null, "Node 应用进程已清理");
}

async function startApp() {
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts")], {
    cwd: workDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 300; attempt += 1) {
      if (child.exitCode !== null) throw new Error(`Node 应用提前退出：\n${output}`);
      try {
        const response = await fetch(`${baseUrl}/api/playground/state`);
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {
        // HTTP 服务仍在启动。
      }
      await delay(200);
    }
    assert.ok(ready, `Node 应用已就绪：\n${output}`);
    return { child, baseUrl };
  } catch (error) {
    await stopApp(child, baseUrl).catch(() => {});
    throw error;
  }
}

async function request(baseUrl, path, body, method = body === undefined ? "GET" : "POST") {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${path} 返回 HTTP ${response.status}：${JSON.stringify(payload)}`);
  return payload;
}

function assertTemplateHasNoConnectionSecret(value, description) {
  const serialized = JSON.stringify(value);
  assert.ok(!serialized.includes(secret), `${description} 不含连接密钥值`);
  assert.ok(!serialized.includes(`"${secretField}"`), `${description} 不含连接密钥字段`);
}

try {
  let app = await startApp();
  try {
    const connection = await request(app.baseUrl, "/api/playground/connect", {
      profile: {
        id: serverId,
        name: serverName,
        transport: "stdio",
        command: process.execPath,
        args: [exampleServer],
        cwd: projectRoot,
        [secretField]: secret,
      },
    });
    assert.equal(connection.state?.connected, true, "已连接真实 stdio MCP 示例服务器");
    assert.equal(connection.state?.profile?.id, serverId, "当前连接显示正确的服务器标识");
    assert.equal(connection.state?.profile?.name, serverName, "当前连接显示正确的服务器名称");
    assertTemplateHasNoConnectionSecret(connection, "连接响应");
    const storedConnections = await readFile(resolve(workDirectory, ".tmp/connection-playground-profiles.json"), "utf8");
    assertTemplateHasNoConnectionSecret(storedConnections, "连接配置持久化文件");

    const catalog = await request(app.baseUrl, "/api/tool-catalog");
    assert.ok(catalog.tools.some((tool) => tool.serverId === serverId && tool.name === "echo_schema"),
      "工具目录发现真实服务器上的 echo_schema");

    const expectedArguments = {
      text: "重启后也能重复执行的参数",
      count: 2,
      enabled: true,
      mode: "快速",
      labels: ["日常"],
      nested: { region: "华东", weight: 1.5 },
    };
    const expectedTemplateArguments = { ...expectedArguments, text: "{{message}}" };
    const expectedRunArguments = { ...expectedArguments, count: 3 };

    const { chromium } = await import("playwright");
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const browserConsoleErrors = [];
    const browserPageErrors = [];
    const browserHttpErrors = [];
    page.on("console", (message) => {
      const knownUnsupportedPromptRequest = /^Failed to load resource: the server responded with a status of 501 \(/.test(message.text());
      const knownMissingStylesheet = message.text().includes("/tool-chains.css");
      if (message.type() === "error" && !knownUnsupportedPromptRequest && !knownMissingStylesheet) {
        browserConsoleErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => browserPageErrors.push(error.message));
    page.on("response", (response) => {
      const expectedUnsupportedPromptRequest = new URL(response.url()).pathname === "/api/prompt-templates"
        && response.status() === 501;
      if (response.status() >= 500 && !expectedUnsupportedPromptRequest) {
        browserHttpErrors.push(`${response.status()} ${response.url()}`);
      }
    });
    const templateRunRequests = [];
    page.on("request", (browserRequest) => {
      if (browserRequest.method() === "POST"
        && /\/api\/tool-call-presets\/[^/]+\/run$/.test(new URL(browserRequest.url()).pathname)) {
        templateRunRequests.push(browserRequest.url());
      }
    });
    await page.goto(app.baseUrl, { waitUntil: "domcontentloaded" });
    await page.locator("#tool-call-presets-tab").click();

    const form = page.locator("#tool-call-preset-form");
    await form.waitFor({ state: "visible" });
    await form.locator(`[name="serverId"] option[value="${serverId}"]`).waitFor({ state: "attached" });
    await form.locator('[name="serverId"]').selectOption(serverId);
    await form.locator('[name="toolName"] option[value="echo_schema"]').waitFor({ state: "attached" });
    await form.locator('[name="toolName"]').selectOption("echo_schema");
    await form.locator('[name="name"]').fill("常用文本回显");
    await form.locator('[name="arguments"]').fill(JSON.stringify(expectedTemplateArguments, null, 2));
    const createResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/tool-call-presets") && response.request().method() === "POST",
    );
    await form.locator("#tool-call-preset-save").click();
    const createResponse = await createResponsePromise;
    assert.ok(createResponse.ok(), `模板保存返回 HTTP ${createResponse.status()}`);
    const createPayload = await createResponse.json();
    const preset = createPayload.preset;
    assert.ok(preset?.id, "通过模板表单保存并获得标识");
    assert.equal(preset.serverId, serverId, "模板关联当前 MCP 连接");
    assert.equal(preset.toolName, "echo_schema", "模板显示工具名称");
    assert.deepEqual(preset.arguments, expectedTemplateArguments, "模板表单保存完整的 JSON 参数");
    assert.deepEqual(preset.variables.map(({ name }) => name), ["message"], "模板将文本参数识别为待填写变量");
    assertTemplateHasNoConnectionSecret(createPayload, "模板创建响应");

    const presetCard = page.locator(`[data-preset-id="${preset.id}"]`);
    await presetCard.waitFor({ state: "visible" });
    await presetCard.locator(".tool-call-preset-arguments > summary").click();
    const cardText = await presetCard.innerText();
    assert.ok(cardText.includes(serverName), "模板卡片展示关联的 MCP 连接名称");
    assert.ok(cardText.includes("echo_schema"), "模板卡片展示工具名称");
    assert.ok(cardText.includes("{{message}}"), "模板卡片展示含变量的参数预览");
    assert.ok(!cardText.includes(secret), "模板界面不显示连接密钥");

    await presetCard.locator("[data-preset-edit]").click();
    assert.equal(await form.locator('[name="name"]').inputValue(), "常用文本回显", "编辑操作载入模板名称");
    assert.equal(await form.locator("#tool-call-preset-save").textContent(), "更新模板", "编辑时更新提交按钮文案");
    await form.locator('[name="name"]').fill("取消后不应保存");
    await form.locator("#tool-call-preset-cancel").click();
    assert.equal(await form.locator('[name="name"]').inputValue(), "", "取消编辑清空表单内容");
    assert.equal(await form.locator("#tool-call-preset-save").textContent(), "保存模板", "取消后恢复创建按钮文案");
    assert.equal(await form.locator("#tool-call-preset-cancel").isVisible(), false, "取消后隐藏取消编辑按钮");

    await presetCard.locator("[data-preset-edit]").click();
    const updatedTemplateArguments = { ...expectedTemplateArguments, count: 3 };
    await form.locator('[name="name"]').fill("日常文本回显");
    await form.locator('[name="arguments"]').fill(JSON.stringify(updatedTemplateArguments, null, 2));
    const updateResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith(`/api/tool-call-presets/${preset.id}`) && response.request().method() === "PATCH",
    );
    await form.locator("#tool-call-preset-save").click();
    const updateResponse = await updateResponsePromise;
    assert.ok(updateResponse.ok(), `模板编辑返回 HTTP ${updateResponse.status()}`);
    const updatePayload = await updateResponse.json();
    assert.equal(updatePayload.preset.name, "日常文本回显", "编辑保存模板名称");
    assert.deepEqual(updatePayload.preset.arguments, updatedTemplateArguments, "编辑保存新的工具参数");
    assert.deepEqual(updatePayload.preset.variables.map(({ name }) => name), ["message"], "编辑后保留变量定义");
    assertTemplateHasNoConnectionSecret(updatePayload, "模板编辑响应");
    assert.equal(await form.locator("#tool-call-preset-save").textContent(), "保存模板", "更新后恢复创建按钮文案");
    assert.equal(await form.locator("#tool-call-preset-cancel").isVisible(), false, "更新后隐藏取消编辑按钮");

    const updatedCard = page.locator(`[data-preset-id="${preset.id}"]`);
    await updatedCard.waitFor({ state: "visible" });
    const duplicateResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith(`/api/tool-call-presets/${preset.id}/duplicate`) && response.request().method() === "POST",
    );
    await updatedCard.locator("[data-preset-duplicate]").click();
    const duplicateResponse = await duplicateResponsePromise;
    assert.ok(duplicateResponse.ok(), `复制模板返回 HTTP ${duplicateResponse.status()}`);
    const duplicatePayload = await duplicateResponse.json();
    const duplicate = duplicatePayload.preset;
    assert.ok(duplicate.id && duplicate.id !== preset.id, "复制模板创建独立标识");
    assert.equal(duplicate.name, "日常文本回显（副本）", "副本使用清晰的默认名称");
    assert.deepEqual(duplicate.arguments, updatedTemplateArguments, "副本保留编辑后的参数");
    assert.equal(duplicate.lastRun, undefined, "副本不继承最近执行结果");
    assertTemplateHasNoConnectionSecret(duplicatePayload, "模板复制响应");

    const duplicateCard = page.locator(`[data-preset-id="${duplicate.id}"]`);
    await duplicateCard.waitFor({ state: "visible" });
    page.once("dialog", (dialog) => dialog.accept());
    const deleteResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith(`/api/tool-call-presets/${duplicate.id}`) && response.request().method() === "DELETE",
    );
    await duplicateCard.locator("[data-preset-delete]").click();
    const deleteResponse = await deleteResponsePromise;
    assert.ok(deleteResponse.ok(), `删除模板返回 HTTP ${deleteResponse.status()}`);
    assert.equal((await deleteResponse.json()).removed, true, "删除操作确认移除模板");
    await duplicateCard.waitFor({ state: "detached" });

    await presetCard.locator('[data-preset-variable="message"]').fill(expectedArguments.text);
    const runResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith(`/api/tool-call-presets/${preset.id}/run`)
      && response.request().method() === "POST",
    );
    await presetCard.locator("[data-preset-run]").click();
    const browserRunResponse = await runResponsePromise;
    assert.ok(browserRunResponse.ok(), `模板执行返回 HTTP ${browserRunResponse.status()}`);
    const runResponse = await browserRunResponse.json();
    assert.equal(runResponse.status, "success", "真实 MCP 工具调用成功");
    assert.deepEqual(runResponse.arguments, expectedRunArguments, "模板变量已替换为本次填写的参数");
    assert.deepEqual(runResponse.result.structuredContent?.received, expectedRunArguments,
      "真实 MCP 服务器返回了本次填写的全部参数");
    assert.ok(runResponse.historyCallId, "执行结果关联到调用历史");
    assertTemplateHasNoConnectionSecret(runResponse, "模板执行响应");

    const resultHistoryResponsePromise = page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/tool-call-history/${runResponse.historyCallId}`
      && response.request().method() === "GET",
    );
    await presetCard.locator("[data-preset-result]").click();
    const resultHistoryResponse = await resultHistoryResponsePromise;
    assert.ok(resultHistoryResponse.ok(), `结果详情读取历史返回 HTTP ${resultHistoryResponse.status()}`);
    const resultHistory = await resultHistoryResponse.json();
    assert.deepEqual(resultHistory.call.arguments, expectedRunArguments, "结果详情从调用历史读取了实际参数");
    assert.deepEqual(resultHistory.call.result, runResponse.result, "结果详情从调用历史读取了真实 MCP 返回结果");
    const resultDetail = presetCard.locator("[data-preset-result-detail]");
    await resultDetail.waitFor({ state: "visible" });
    await resultDetail.filter({ hasText: expectedRunArguments.text }).waitFor({ state: "visible" });
    assert.ok((await resultDetail.innerText()).includes(expectedRunArguments.text), "模板卡片显示真实 MCP 工具返回结果");
    assert.equal(templateRunRequests.length, 1, "查看执行结果详情不会再次运行模板");
    const resultCardText = await presetCard.innerText();
    assert.ok(resultCardText.includes(expectedRunArguments.text), "模板卡片展示最近一次真实结果");
    assert.ok(!resultCardText.includes(secret), "结果界面不显示连接密钥");

    const history = await request(app.baseUrl, `/api/tool-call-history/${runResponse.historyCallId}`);
    assert.equal(history.call.serverId, serverId, "调用详情显示当前连接标识");
    assert.equal(history.call.serverName, serverName, "调用详情显示当前连接名称");
    assert.equal(history.call.toolName, "echo_schema", "调用详情显示工具名称");
    assert.deepEqual(history.call.arguments, expectedRunArguments, "调用详情保存了实际执行参数");
    assert.deepEqual(history.call.result, runResponse.result, "调用详情保存了真实 MCP 返回结果");
    assertTemplateHasNoConnectionSecret(history, "调用历史详情");
    assert.deepEqual(browserConsoleErrors, [], "浏览器无 console.error");
    assert.deepEqual(browserPageErrors, [], "浏览器无未处理页面异常");
    assert.deepEqual(browserHttpErrors, [], "浏览器请求无 HTTP 5xx");
    await browser.close();
    browser = undefined;

    const storedTemplatePath = resolve(workDirectory, ".tmp/tool-call-presets.json");
    const storedTemplateJson = await readFile(storedTemplatePath, "utf8");
    assertTemplateHasNoConnectionSecret(storedTemplateJson, "模板持久化文件");
    assert.ok(JSON.parse(storedTemplateJson).some((item) => item.id === preset.id), "模板已写入隔离存储目录");

    await stopApp(app.child, app.baseUrl);
    app = await startApp();
    const restored = await request(app.baseUrl, `/api/tool-call-presets/${preset.id}`);
    assert.equal(restored.preset.name, "日常文本回显", "重启后仍可读取已编辑的模板名称");
    assert.deepEqual(restored.preset.arguments, updatedTemplateArguments, "重启后仍可读取已编辑的模板参数");
    assert.equal(restored.preset.lastRun.historyCallId, runResponse.historyCallId, "重启后保留最近一次执行结果引用");
    assertTemplateHasNoConnectionSecret(restored, "重启后的模板响应");

    const restoredHistory = await request(app.baseUrl, `/api/tool-call-history/${runResponse.historyCallId}`);
    assert.deepEqual(restoredHistory.call.arguments, expectedRunArguments, "重启后仍可查看实际调用参数");
    assert.deepEqual(restoredHistory.call.result, runResponse.result, "重启后仍可查看真实 MCP 返回结果");
    assert.deepEqual(restoredHistory.call.result.structuredContent?.received, expectedRunArguments,
      "重启后仍可查看真实 MCP 执行结果");
    const presetList = await request(app.baseUrl, "/api/tool-call-presets");
    assert.ok(presetList.presets.some((item) => item.id === preset.id), "重启后模板仍出现在列表中");
    assertTemplateHasNoConnectionSecret(presetList, "重启后的模板列表响应");
    executionEvidence = {
      presetId: preset.id,
      historyCallId: runResponse.historyCallId,
      status: runResponse.status,
      received: runResponse.result.structuredContent.received,
    };
  } finally {
    await stopApp(app.child, app.baseUrl);
  }

  console.log("工具调用模板端到端冒烟测试通过：", JSON.stringify({
    serverId,
    toolName: "echo_schema",
    ...executionEvidence,
    persistedAfterRestart: true,
    connectionSecretExposed: false,
  }));
} finally {
  await browser?.close().catch(() => {});
  if (previousTmpDirectory === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previousTmpDirectory;
  await rm(workDirectory, { recursive: true, force: true });
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("无法分配本地冒烟测试端口。");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
