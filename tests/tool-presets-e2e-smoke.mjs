import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temporaryRoot = resolve(projectRoot, ".tmp");
await mkdir(temporaryRoot, { recursive: true });
const appDirectory = await mkdtemp(resolve(temporaryRoot, "tool-presets-studio-"));
const artifactDirectory = resolve(temporaryRoot, "tool-presets-validation");
const screenshotPath = resolve(artifactDirectory, "search-notes-presets.png");
const outputPath = resolve(artifactDirectory, "tool-call-output.json");
const serverPath = resolve(projectRoot, "examples/tool_presets/server.mjs");
const serverEntryPath = resolve(projectRoot, "src/server.ts");
const tsxLoaderPath = resolve(projectRoot, "node_modules/tsx/dist/loader.mjs");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const profiles = {
  alpha: {
    id: "alpha-instance",
    name: "alpha-instance",
    transport: "stdio",
    command: process.execPath,
    args: [serverPath, "alpha-instance"],
    cwd: projectRoot,
  },
  beta: {
    id: "beta-instance",
    name: "beta-instance",
    transport: "stdio",
    command: process.execPath,
    args: [serverPath, "beta-instance"],
    cwd: projectRoot,
  },
};
const calls = [];
let browser;
let page;
let studio;

process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
await rm(artifactDirectory, { recursive: true, force: true });
await mkdir(artifactDirectory, { recursive: true });

try {
  studio = startStudio();
  await waitForStudio(studio);

  const { chromium } = await import("playwright");
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });

  await connectProfile("/api/playground/connect", profiles.alpha);
  await connectProfile("/api/playground/connect/add", profiles.beta);
  await page.goto(baseUrl);

  let form = await openTool(profiles.alpha.id);
  await savePresetThroughForm(form, "Alpha migration", { directory: "team-a", query: "migration notes" });
  await savePresetThroughForm(form, "Alpha tokenizer", { directory: "team-a", query: "tokenizer" });

  form = await openTool(profiles.beta.id);
  await savePresetThroughForm(form, "Beta rollback", { directory: "team-b", query: "rollback" });

  const alphaBeforeRestart = await getPresets(profiles.alpha.id);
  const betaBeforeRestart = await getPresets(profiles.beta.id);
  assert.equal(alphaBeforeRestart.length, 2, "Alpha 保存了两份参数预设");
  assert.equal(betaBeforeRestart.length, 1, "Beta 保存了一份参数预设");

  await stopStudio(studio, [profiles.alpha.id, profiles.beta.id]);
  studio = undefined;

  studio = startStudio();
  await waitForStudio(studio);
  await connectProfile("/api/playground/connect", profiles.alpha);
  await connectProfile("/api/playground/connect/add", profiles.beta);

  const sessions = await request("/api/playground/sessions");
  assert.deepEqual(
    sessions.sessions.map((session) => session.id).sort(),
    [profiles.alpha.id, profiles.beta.id].sort(),
    "Studio 重启后重新连接了两个 stdio 实例",
  );

  const alphaAfterRestart = await getPresets(profiles.alpha.id);
  const betaAfterRestart = await getPresets(profiles.beta.id);
  assert.deepEqual(alphaAfterRestart, alphaBeforeRestart, "Studio 重启后 Alpha 的两份预设仍在");
  assert.deepEqual(betaAfterRestart, betaBeforeRestart, "Studio 重启后 Beta 的预设仍在");
  assert.notDeepEqual(alphaAfterRestart, betaAfterRestart, "同名工具的预设按 serverId 隔离");

  await page.goto(baseUrl);
  form = await openTool(profiles.alpha.id);
  await applyPresetThroughForm(form, "Alpha migration", { directory: "team-a", query: "migration notes" });
  const alphaMigrationCall = await callThroughForm(form, profiles.alpha.id, {
    directory: "team-a",
    query: "migration notes",
  });
  calls.push(alphaMigrationCall);
  await page.screenshot({ path: screenshotPath, fullPage: true, animations: "disabled" });

  await applyPresetThroughForm(form, "Alpha tokenizer", { directory: "team-a", query: "tokenizer" });
  await form.locator('[data-field="query"]').fill("staging");
  const alphaEditedCall = await callThroughForm(form, profiles.alpha.id, {
    directory: "team-a",
    query: "staging",
  });
  calls.push(alphaEditedCall);

  const alphaAfterEdit = await getPresets(profiles.alpha.id);
  assert.deepEqual(
    alphaAfterEdit.find((preset) => preset.name === "Alpha tokenizer")?.arguments,
    { directory: "team-a", query: "tokenizer" },
    "修改并调用已应用参数不会覆盖另一份已保存预设",
  );

  form = await openTool(profiles.beta.id);
  const betaOptions = await form.locator("[data-tool-preset-select] option").allTextContents();
  assert.deepEqual(betaOptions.filter((option) => option !== "选择预设…"), ["Beta rollback"], "Beta 表单只列出 Beta 预设");
  await applyPresetThroughForm(form, "Beta rollback", { directory: "team-b", query: "rollback" });
  const betaCall = await callThroughForm(form, profiles.beta.id, {
    directory: "team-b",
    query: "rollback",
  });
  calls.push(betaCall);

  assertExpectedCallOutput(calls);
  const serializedOutput = `${JSON.stringify({ calls }, null, 2)}\n`;
  assertSanitizedOutput(serializedOutput, [projectRoot, appDirectory]);
  await writeFile(outputPath, serializedOutput, "utf8");

  form = await openTool(profiles.alpha.id);
  await deletePresetThroughForm(form, "Alpha migration");
  await deletePresetThroughForm(form, "Alpha tokenizer");
  form = await openTool(profiles.beta.id);
  await deletePresetThroughForm(form, "Beta rollback");

  await page.reload();
  await page.locator("#tool-catalog-tab").waitFor({ state: "visible" });
  form = await openTool(profiles.alpha.id);
  assert.deepEqual(await presetNames(form), [], "刷新後 Alpha 表單沒有預設");
  form = await openTool(profiles.beta.id);
  assert.deepEqual(await presetNames(form), [], "刷新後 Beta 表單沒有預設");
  assert.deepEqual(await getPresets(profiles.alpha.id), [], "刷新後 Alpha 持久化列表為空");
  assert.deepEqual(await getPresets(profiles.beta.id), [], "刷新後 Beta 持久化列表為空");

  const screenshotInfo = await stat(screenshotPath);
  const outputInfo = await stat(outputPath);
  assert.ok(screenshotInfo.size > 0, "保存了验证截图");
  assert.ok(outputInfo.size > 0, "保存了脱敏调用结果");
  console.log("工具参数预设冒烟通过。工件目录：.tmp/tool-presets-validation/");
} finally {
  await browser?.close().catch(() => {});
  if (studio) await stopStudio(studio, [profiles.alpha.id, profiles.beta.id]);
  await rm(appDirectory, { recursive: true, force: true });
}

async function connectProfile(endpoint, profile) {
  const payload = await request(endpoint, { profile });
  assert.equal(payload.state.connected, true, `连接 ${profile.id} stdio MCP 实例${payload.error ? `：${payload.error}` : ""}`);
}

async function getPresets(serverId) {
  const query = new URLSearchParams({ serverId, toolName: "search_notes" });
  const payload = await request(`/api/tool-form-presets?${query}`);
  return payload.presets;
}

async function openTool(serverId) {
  await page.evaluate(({ targetServerId }) => {
    window.dispatchEvent(new CustomEvent("tool-catalog:open-tool", {
      detail: { serverId: targetServerId, toolName: "search_notes" },
    }));
  }, { targetServerId: serverId });
  await page.waitForFunction((targetServerId) => {
    const detail = document.querySelector("#tool-catalog-detail");
    const serverLabel = detail?.querySelector(".tool-catalog-detail-server")?.textContent ?? "";
    const toolName = detail?.querySelector(".tool-catalog-detail-heading h3")?.textContent;
    return toolName === "search_notes" && serverLabel.includes(targetServerId);
  }, serverId);
  const form = page.locator("#tool-catalog-detail .tool-catalog-input-form");
  await form.waitFor({ state: "visible" });
  await form.locator('[data-field="directory"]').waitFor({ state: "visible" });
  await form.locator("[data-tool-preset-select]").waitFor({ state: "visible" });
  return form;
}

async function savePresetThroughForm(form, name, args) {
  await form.locator('[data-field="directory"]').selectOption(args.directory);
  await form.locator('[data-field="query"]').fill(args.query);

  const dialogPromise = page.waitForEvent("dialog");
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/tool-form-presets") && response.request().method() === "POST",
  );
  const clickPromise = form.locator("[data-save-tool-preset]").click();
  const dialog = await dialogPromise;
  assert.equal(dialog.type(), "prompt", "保存预设时通过表单名称提示输入名称");
  await dialog.accept(name);
  await Promise.all([clickPromise, responsePromise]);
  await form.locator("[data-tool-preset-select] option").filter({ hasText: name }).waitFor({ state: "attached" });
}

async function applyPresetThroughForm(form, name, expectedArgs) {
  const select = form.locator("[data-tool-preset-select]");
  await select.selectOption({ label: name });
  await form.locator("[data-apply-tool-preset]").click();
  await page.waitForFunction(({ directory, query }) => {
    const formElement = document.querySelector("#tool-catalog-detail .tool-catalog-input-form");
    return formElement?.querySelector('[data-field="directory"]')?.value === directory
      && formElement?.querySelector('[data-field="query"]')?.value === query;
  }, expectedArgs);
  assert.deepEqual(await readFormArguments(form), expectedArgs, `手动应用 ${name} 预设填入预期参数`);
}

async function readFormArguments(form) {
  return {
    directory: await form.locator('[data-field="directory"]').inputValue(),
    query: await form.locator('[data-field="query"]').inputValue(),
  };
}

async function callThroughForm(form, serverId, expectedArgs) {
  const callUrl = `${baseUrl}/api/tool-catalog/${encodeURIComponent(serverId)}/search_notes/call`;
  const responsePromise = page.waitForResponse((response) => response.url() === callUrl);
  await form.locator("button[type=submit]").click();
  const response = await responsePromise;
  assert.ok(response.ok(), `search_notes 调用返回 HTTP ${response.status()}`);
  const payload = await response.json();
  assert.deepEqual(payload.request.params.arguments, expectedArgs, "页面表单提交了预期调用参数");

  const result = payload.result?.structuredContent;
  assert.equal(result?.instance, serverId, "真实 stdio 服务回显了对应的实例标签");
  assert.deepEqual(result?.receivedArguments, expectedArgs, "真实 stdio 服务收到页面实际提交的参数");
  return {
    instance: result.instance,
    arguments: result.receivedArguments,
    results: result.results.map((entry) => ({
      file: entry.file,
      matches: entry.matches.map((match) => ({ line: match.line, text: match.text })),
    })),
  };
}

async function deletePresetThroughForm(form, name) {
  const select = form.locator("[data-tool-preset-select]");
  await select.selectOption({ label: name });
  const dialogPromise = page.waitForEvent("dialog");
  const responsePromise = page.waitForResponse((response) =>
    response.url().includes("/api/tool-form-presets/") && response.request().method() === "DELETE",
  );
  const clickPromise = form.locator("[data-delete-tool-preset]").click();
  const dialog = await dialogPromise;
  assert.equal(dialog.type(), "confirm", "通过表单确认删除预设");
  await dialog.accept();
  await Promise.all([clickPromise, responsePromise]);
  await form.locator("[data-tool-preset-select] option").filter({ hasText: name }).waitFor({ state: "detached" });
}

async function presetNames(form) {
  return (await form.locator("[data-tool-preset-select] option").allTextContents())
    .filter((name) => name !== "选择预设…");
}

function assertExpectedCallOutput(output) {
  assert.deepEqual(output.map(({ instance, arguments: args }) => ({ instance, arguments: args })), [
    { instance: "alpha-instance", arguments: { directory: "team-a", query: "migration notes" } },
    { instance: "alpha-instance", arguments: { directory: "team-a", query: "staging" } },
    { instance: "beta-instance", arguments: { directory: "team-b", query: "rollback" } },
  ], "工件记录三次真实调用及实际参数");
  assert.deepEqual(output.map((call) => call.results), [
    [{ file: "release-checklist.md", matches: [{ line: 3, text: "Before the release, confirm the changelog and migration notes are ready." }] }],
    [{ file: "search-notes.md", matches: [{ line: 4, text: "Use the staging directory when checking a new tokenizer." }] }],
    [{ file: "on-call.md", matches: [{ line: 4, text: "Keep the rollback plan beside the deployment notes." }] }],
  ], "每次调用都返回对应示例笔记中的实际匹配行");
}

function assertSanitizedOutput(serialized, privatePaths) {
  for (const privatePath of privatePaths) {
    if (privatePath) assert.equal(serialized.includes(privatePath), false, "调用结果不包含工作区或 Studio 临时目录");
  }
  assert.doesNotMatch(serialized, /(?:\/data\/|\/home\/|\/root\/|\/tmp\/|[A-Za-z]:\\)/, "调用结果不含机器绝对路径");
  assert.doesNotMatch(serialized, /node_modules|process\.env|(?:^|\n)\s*(?:HOME|PATH)=/i, "调用结果不含运行环境信息");
  const parsed = JSON.parse(serialized);
  assert.deepEqual(Object.keys(parsed), ["calls"], "工件只包含精简调用输出");
  for (const call of parsed.calls) {
    assert.deepEqual(Object.keys(call), ["instance", "arguments", "results"], "调用记录仅包含允许展示的字段");
    for (const result of call.results) {
      assert.equal(result.file.includes("/"), false, "结果仅包含示例文件名");
      assert.equal(result.file.includes("\\"), false, "结果仅包含示例文件名");
    }
  }
}

async function request(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `本地 Studio 请求返回 HTTP ${response.status}${payload.error ? `：${payload.error}` : ""}`);
  return payload;
}

function startStudio() {
  const child = spawn(process.execPath, ["--import", tsxLoaderPath, serverEntryPath], {
    cwd: appDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "ignore", "ignore"],
  });
  return child;
}

async function waitForStudio(child) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null) throw new Error("Studio 在 HTTP 服务就绪前退出");
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* Wait for the local listener to start. */ }
    await delay(200);
  }
  throw new Error("Studio 未能在 60 秒内启动");
}

async function stopStudio(child, serverIds) {
  for (const serverId of serverIds) {
    await request(`/api/playground/disconnect/${encodeURIComponent(serverId)}`, {}).catch(() => {});
  }
  if (child.exitCode !== null) return;
  signalProcessTree(child, "SIGTERM");
  await waitForExit(child, 2_000);
  if (child.exitCode === null) {
    signalProcessTree(child, "SIGKILL");
    await waitForExit(child, 2_000);
  }
}

function waitForExit(child, milliseconds) {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise((resolveExit) => {
    const timer = setTimeout(resolveExit, milliseconds);
    child.once("exit", () => {
      clearTimeout(timer);
      resolveExit();
    });
  });
}

function signalProcessTree(child, signal) {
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
