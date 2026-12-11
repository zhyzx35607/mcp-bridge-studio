import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/tool-forms-server.mjs");
const scratchRoot = resolve(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "tool-call-presets-e2e-smoke-"));
const serverId = "tool-call-presets-e2e-smoke";
const serverName = "工具模板真实服务器";
const secretField = "apiKey";
const secret = `模板密钥哨兵-${crypto.randomUUID()}`;
const tsxLoader = resolve(projectRoot, "node_modules/tsx/dist/loader.mjs");
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
let browser;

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
    for (let attempt = 0; attempt < 100; attempt += 1) {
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

    const catalog = await request(app.baseUrl, "/api/tool-catalog");
    assert.ok(catalog.tools.some((tool) => tool.serverId === serverId && tool.name === "echo_schema"),
      "工具目录发现真实服务器上的 echo_schema");

    const createResponse = await request(app.baseUrl, "/api/tool-call-presets", {
      serverId,
      toolName: "echo_schema",
      name: "常用文本回显",
      arguments: {
        text: "{{message}}",
        count: 2,
        enabled: true,
        mode: "快速",
        labels: ["日常"],
        nested: { region: "华东", weight: 1.5 },
      },
    });
    const preset = createResponse.preset;
    assert.ok(preset?.id, "模板已保存并获得标识");
    assert.equal(preset.serverId, serverId, "模板关联当前 MCP 连接");
    assert.equal(preset.toolName, "echo_schema", "模板显示工具名称");
    assert.deepEqual(preset.variables.map(({ name }) => name), ["message"], "模板将文本参数识别为待填写变量");
    assertTemplateHasNoConnectionSecret(createResponse, "模板创建响应");

    const runResponse = await request(app.baseUrl, `/api/tool-call-presets/${preset.id}/run`, {
      variables: { message: "重启后也能重复执行的参数" },
    });
    const expectedArguments = {
      text: "重启后也能重复执行的参数",
      count: 2,
      enabled: true,
      mode: "快速",
      labels: ["日常"],
      nested: { region: "华东", weight: 1.5 },
    };
    assert.equal(runResponse.status, "success", "真实 MCP 工具调用成功");
    assert.deepEqual(runResponse.arguments, expectedArguments, "模板变量已替换为本次填写的参数");
    assert.deepEqual(runResponse.result.structuredContent?.received, expectedArguments,
      "真实 MCP 服务器返回了本次填写的全部参数");
    assert.ok(runResponse.historyCallId, "执行结果关联到调用历史");
    assertTemplateHasNoConnectionSecret(runResponse, "模板执行响应");

    const history = await request(app.baseUrl, `/api/tool-call-history/${runResponse.historyCallId}`);
    assert.equal(history.call.serverId, serverId, "调用详情显示当前连接标识");
    assert.equal(history.call.serverName, serverName, "调用详情显示当前连接名称");
    assert.equal(history.call.toolName, "echo_schema", "调用详情显示工具名称");
    assert.deepEqual(history.call.arguments, expectedArguments, "调用详情保存了实际执行参数");
    assert.deepEqual(history.call.result, runResponse.result, "调用详情保存了真实 MCP 返回结果");
    assertTemplateHasNoConnectionSecret(history, "调用历史详情");

    const { chromium } = await import("playwright");
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const toolCallRequests = [];
    page.on("request", (browserRequest) => {
      if (browserRequest.method() === "POST"
        && /\/api\/(?:tool-call-presets\/[^/]+\/run|tool-catalog\/[^/]+\/[^/]+\/call)$/.test(browserRequest.url())) {
        toolCallRequests.push(browserRequest.url());
      }
    });
    await page.goto(app.baseUrl, { waitUntil: "domcontentloaded" });
    await page.locator("#tool-call-presets-tab").click();
    const presetCard = page.locator(`[data-preset-id="${preset.id}"]`);
    await presetCard.waitFor({ state: "visible" });
    const cardText = await presetCard.innerText();
    assert.ok(cardText.includes(serverName), "模板卡片展示关联的 MCP 连接名称");
    assert.ok(cardText.includes("echo_schema"), "模板卡片展示工具名称");
    assert.ok(cardText.includes("{{message}}"), "模板卡片展示含变量的参数预览");
    assert.ok(cardText.includes("重启后也能重复执行的参数"), "模板卡片展示最近一次真实结果");
    assert.ok(!cardText.includes(secret), "模板界面不显示连接密钥");

    const variableInput = presetCard.locator('[data-preset-variable="message"]');
    await variableInput.fill("浏览器表单变量检查");
    await presetCard.locator("[data-preset-result]").click();
    const resultDetail = presetCard.locator("[data-preset-result-detail]");
    await resultDetail.waitFor({ state: "visible" });
    assert.ok((await resultDetail.innerText()).includes("重启后也能重复执行的参数"), "点击最近结果后可查看真实工具返回详情");
    assert.deepEqual(toolCallRequests, [], "浏览器检查没有重复执行 MCP 工具");
    await browser.close();
    browser = undefined;

    const storedTemplatePath = resolve(workDirectory, ".tmp/tool-call-presets.json");
    const storedTemplateJson = await readFile(storedTemplatePath, "utf8");
    assertTemplateHasNoConnectionSecret(storedTemplateJson, "模板持久化文件");
    assert.ok(JSON.parse(storedTemplateJson).some((item) => item.id === preset.id), "模板已写入隔离存储目录");

    await stopApp(app.child, app.baseUrl);
    app = await startApp();
    const restored = await request(app.baseUrl, `/api/tool-call-presets/${preset.id}`);
    assert.equal(restored.preset.name, "常用文本回显", "重启后仍可读取已保存的模板");
    assert.equal(restored.preset.lastRun.historyCallId, runResponse.historyCallId, "重启后保留最近一次执行结果引用");
    assertTemplateHasNoConnectionSecret(restored, "重启后的模板响应");

    const restoredHistory = await request(app.baseUrl, `/api/tool-call-history/${runResponse.historyCallId}`);
    assert.deepEqual(restoredHistory.call.arguments, expectedArguments, "重启后仍可查看实际调用参数");
    assert.deepEqual(restoredHistory.call.result.structuredContent?.received, expectedArguments,
      "重启后仍可查看真实 MCP 执行结果");
    const presetList = await request(app.baseUrl, "/api/tool-call-presets");
    assert.ok(presetList.presets.some((item) => item.id === preset.id), "重启后模板仍出现在列表中");
    assertTemplateHasNoConnectionSecret(presetList, "重启后的模板列表响应");
  } finally {
    await stopApp(app.child, app.baseUrl);
  }

  console.log("工具调用模板端到端冒烟测试通过：已连接真实 MCP 服务器、保存并执行变量模板、查看调用详情，并验证重启后的持久化与密钥隔离。");
} finally {
  await browser?.close().catch(() => {});
  await rm(workDirectory, { recursive: true, force: true });
  await rmdir(scratchRoot).catch(() => {});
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
