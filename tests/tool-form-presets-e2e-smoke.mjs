import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scratchRoot = resolve(process.env.TMPDIR || tmpdir());
await mkdir(scratchRoot, { recursive: true });
const appDirectory = await mkdtemp(resolve(scratchRoot, "tool-form-presets-e2e-"));
const serverId = "tool-form-presets-e2e";
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const serverPath = resolve(projectRoot, "examples/tool-forms-server.mjs");
const tsxLoader = resolve(projectRoot, "node_modules/tsx/dist/loader.mjs");
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");

const child = spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts")], {
  cwd: appDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
child.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
child.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
let browser;

async function request(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${path} 返回 HTTP ${response.status}`);
  return payload;
}

try {
  await waitForApp();
  const { chromium } = await import("playwright");
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  const { state } = await request("/api/playground/connect", {
    profile: {
      id: serverId,
      name: "参数预设冒烟服务器",
      transport: "stdio",
      command: process.execPath,
      args: [serverPath],
      cwd: projectRoot,
    },
  });
  assert.equal(state.connected, true, "连接本地 stdio MCP Server");

  await page.goto(baseUrl);
  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-search").fill("echo_schema");
  await page.locator(".tool-catalog-item-main").filter({ hasText: "echo_schema" }).click();

  const form = page.locator(".tool-catalog-input-form");
  await form.waitFor({ state: "visible" });
  const presetStorageHint = form.locator(".tool-form-presets .tool-form-preset-status").first();
  await presetStorageHint.waitFor({ state: "visible" });
  assert.equal(
    (await presetStorageHint.textContent())?.trim(),
    "预设文件位于应用启动时的工作目录下：.tmp/tool-form-presets.json。",
    "工具详情说明命名参数预设保存在应用启动工作目录下的本地文件",
  );
  const field = (path) => form.locator(`[data-field="${path}"]`);
  await field("text").fill("参数预设回归");
  await field("count").fill("12");
  await field("enabled").check();
  await field("mode").selectOption("完整");
  await form.locator('[data-array-add="labels"]').click();
  await field("labels.0").fill("smoke");
  await field("nested.region").fill("本地测试");
  await field("nested.weight").fill("1.5");

  const expectedArguments = {
    text: "参数预设回归",
    count: 12,
    enabled: true,
    mode: "完整",
    labels: ["smoke"],
    nested: { region: "本地测试", weight: 1.5 },
  };
  const saveDialogPromise = page.waitForEvent("dialog");
  const saveClick = form.locator("[data-save-tool-preset]").click();
  const saveDialog = await saveDialogPromise;
  assert.equal(saveDialog.type(), "prompt", "通过真实表单保存预设");
  await saveDialog.accept("端到端参数");
  await saveClick;

  const renameDialogPromise = page.waitForEvent("dialog");
  const renameResponsePromise = page.waitForResponse((response) =>
    response.url().includes("/api/tool-form-presets/") && response.request().method() === "PATCH",
  );
  const renameClick = form.locator("[data-rename-tool-preset]").click();
  const renameDialog = await renameDialogPromise;
  assert.equal(renameDialog.type(), "prompt", "可从真实工具表单重命名预设");
  await renameDialog.accept("端到端参数改名");
  await renameClick;
  const renameResponse = await renameResponsePromise;
  assert.ok(renameResponse.ok(), "预设重命名写入持久化存储");

  await field("text").fill("刷新前临时值");
  await page.reload();
  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-search").fill("echo_schema");
  await page.locator(".tool-catalog-item-main").filter({ hasText: "echo_schema" }).click();

  const reopenedForm = page.locator(".tool-catalog-input-form");
  const reopenedField = (path) => reopenedForm.locator(`[data-field="${path}"]`);
  const presetSelect = reopenedForm.locator("[data-tool-preset-select]");
  await presetSelect.locator("option").filter({ hasText: "端到端参数改名" }).waitFor({ state: "attached" });
  await presetSelect.selectOption({ label: "端到端参数改名" });
  await reopenedForm.locator("[data-apply-tool-preset]").click();
  await page.waitForFunction(() => document.querySelector('.tool-catalog-input-form [data-field="text"]')?.value === "参数预设回归");
  await reopenedField("text").fill("调用前修改");
  await reopenedField("count").fill("13");

  const calledArguments = { ...expectedArguments, text: "调用前修改", count: 13 };

  const callUrl = `${baseUrl}/api/tool-catalog/${serverId}/echo_schema/call`;
  const callResponsePromise = page.waitForResponse((response) => response.url() === callUrl);
  await reopenedForm.locator("button[type=submit]").click();
  const callResponse = await callResponsePromise;
  assert.ok(callResponse.ok(), `预设再次执行返回 HTTP ${callResponse.status()}`);
  const call = await callResponse.json();
  assert.deepEqual(call.result.structuredContent.received, calledArguments, "本地 MCP 工具收到调用前修改过的参数");
  assert.deepEqual(JSON.parse(callResponse.request().postData()).arguments, calledArguments, "现有调用表单提交修改后的参数");

  const savedPresets = await request(`/api/tool-form-presets?serverId=${serverId}&toolName=echo_schema`);
  assert.equal(savedPresets.presets.length, 1, "页面刷新后预设仍保存在本地");
  assert.deepEqual(savedPresets.presets[0].arguments, expectedArguments, "编辑表单参数不会覆盖已保存的预设");

  const deleteDialogPromise = page.waitForEvent("dialog");
  const deleteResponsePromise = page.waitForResponse((response) =>
    response.url().includes("/api/tool-form-presets/") && response.request().method() === "DELETE",
  );
  const deleteClick = reopenedForm.locator("[data-delete-tool-preset]").click();
  const deleteDialog = await deleteDialogPromise;
  assert.equal(deleteDialog.type(), "confirm", "删除预设前显示确认提示");
  await deleteDialog.accept();
  await deleteClick;
  const deleteResponse = await deleteResponsePromise;
  assert.ok(deleteResponse.ok(), "预设删除写入持久化存储");
  const remainingPresets = await request(`/api/tool-form-presets?serverId=${serverId}&toolName=echo_schema`);
  assert.deepEqual(remainingPresets.presets, [], "删除后预设列表不再包含该项");

  console.log("工具参数预设端到端冒烟通过：真实表单保存、重命名、选择、执行和删除预设。");
} finally {
  await browser?.close().catch(() => {});
  if (child.exitCode === null) {
    await request(`/api/playground/disconnect/${serverId}`, {}).catch(() => {});
    signalProcessTree("SIGTERM");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree("SIGKILL");
  }
  await rm(appDirectory, { recursive: true, force: true });
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`工作台提前退出，退出码 ${child.exitCode}\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* The local HTTP listener is still starting. */ }
    await delay(200);
  }
  throw new Error(`工作台未能在 60 秒内启动\n${appOutput}`);
}

function signalProcessTree(signal) {
  if (process.platform === "win32") child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (child.pid !== undefined) {
    try { process.kill(-child.pid, signal); } catch { /* The process group may have exited. */ }
  }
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
