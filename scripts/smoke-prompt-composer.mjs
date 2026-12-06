import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/prompt-workbench/server.mjs");
const noPromptServer = resolve(projectRoot, "examples/connection-playground-server.mjs");
const sourceServer = resolve(projectRoot, "src/server.ts");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const scratchRoot = resolve(projectRoot, ".tmp");
const evidencePath = resolve(scratchRoot, "prompt-workbench-browser-smoke.json");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "prompt-workbench-smoke-"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".cache/playwright");
const { chromium } = await import("playwright");

const evidence = { startedAt: new Date().toISOString(), actions: [] };
let app;
let browser;

function record(action, details = {}) {
  evidence.actions.push({ at: new Date().toISOString(), action, ...details });
  return writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
}

function startApp() {
  const child = spawn(process.execPath, ["--import", "tsx", sourceServer], {
    cwd: workDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { child.output += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { child.output += chunk; });
  return child;
}

function signalProcessTree(child, signal) {
  if (process.platform === "win32") child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (child.pid !== undefined) {
    try { process.kill(-child.pid, signal); } catch { /* The process group may already have exited. */ }
  }
}

async function stopApp(child) {
  if (!child || child.exitCode !== null) return;
  await fetch(`${baseUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
  signalProcessTree(child, "SIGTERM");
  await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2500)]);
  if (child.exitCode === null) {
    signalProcessTree(child, "SIGKILL");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(1500)]);
  }
}

async function waitForApp(child) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`应用提前退出：\n${child.output}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* 应用仍在启动。 */ }
    await delay(200);
  }
  throw new Error(`应用未能启动：\n${child.output}`);
}

try {
  app = startApp();
  await waitForApp(app);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => { window.__promptClipboard = text; } },
    });
  });
  const page = await context.newPage();
  await page.goto(baseUrl);
  await page.locator("#example-profile").click();
  assert.equal(await page.locator("#profile-name").inputValue(), "提示词工作台示例", "连接面板提供提示词示例入口");
  assert.ok((await page.locator("#profile-args").inputValue()).includes("examples/prompt-workbench/server.mjs"), "示例入口使用随附的 MCP SDK 服务器");
  await page.locator("#profile-cwd").fill(projectRoot);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent === "Connected", undefined, { timeout: 15_000 });
  assert.equal(await page.locator("#prompt-count").textContent(), "2", "MCP prompts/list 返回两个提示词模板");
  await record("连接 SDK 示例服务器并通过 prompts/list 浏览模板", { transport: "stdio", promptCount: 2 });

  await page.locator("#tab-prompts").click();
  const followUpPrompt = page.locator(".tool-item").filter({ hasText: "meeting_follow_up" });
  await followUpPrompt.waitFor({ state: "visible" });
  assert.match(await followUpPrompt.innerText(), /2 个参数/);
  await followUpPrompt.click();
  assert.match(await page.locator(".catalog-detail-heading p").textContent(), /会后跟进邮件/);
  assert.deepEqual(await page.locator(".prompt-field .field-hint").allTextContents(), ["邮件收件人的姓名或称呼。", "需要总结并跟进的会议记录。"], "显示 prompts/list 返回的参数说明");
  const recipient = "项目组";
  const meetingNotes = "检索索引上线改到周五，指标复核由项目组负责。";
  await page.locator('input[name="recipient"]').fill(recipient);
  await page.locator('input[name="meeting_notes"]').fill(meetingNotes);
  await page.locator(".prompt-preset-name").fill("发布周会");
  await page.getByRole("button", { name: "保存组合" }).click();
  await page.locator(".prompt-preset-status").getByText("已保存“发布周会”。").waitFor();
  const promptKey = await page.evaluate(() => Object.keys(localStorage).find((key) => key.startsWith("relay.prompt-workbench.arguments.")));
  assert.ok(promptKey, "参数组合保存在当前浏览器本地存储");
  const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), promptKey);
  assert.deepEqual(stored[0].arguments, { recipient, meeting_notes: meetingNotes });
  await record("填写两个真实参数并保存常用参数组合", { prompt: "meeting_follow_up", name: "发布周会", arguments: { recipient, meeting_notes: meetingNotes } });

  const firstGet = page.waitForResponse((response) => response.url().endsWith("/api/prompt-workbench/meeting_follow_up/get") && response.request().method() === "POST");
  await page.getByRole("button", { name: "获取提示词内容" }).click();
  const firstResponse = await firstGet;
  const firstPayload = await firstResponse.json();
  assert.equal(firstResponse.status(), 200, "真实 prompts/get 调用成功");
  const firstMessages = firstPayload.result.messages;
  const firstText = firstMessages.map((message) => message.content.text).join("\n");
  assert.ok(firstText.includes(recipient) && firstText.includes(meetingNotes), "MCP 服务器返回消息包含两个填写值");
  assert.match(await page.locator(".prompt-result-source").textContent(), /不是模型生成的答案/);
  assert.equal(await page.locator(".prompt-message").count(), 2, "工作台按两条真实消息完整展示对话");
  assert.deepEqual(await page.locator(".prompt-message h3").allTextContents(), ["user", "assistant"], "按 MCP 返回的角色展示消息");
  await page.getByRole("button", { name: "复制对话文本" }).click();
  const copied = await page.evaluate(() => window.__promptClipboard);
  assert.ok(copied.includes(recipient) && copied.includes(meetingNotes) && copied.includes("ASSISTANT\n"), "复制内容包含角色和服务器实际返回的完整消息");
  await record("实际调用 prompts/get 并复制完整消息", { status: firstResponse.status(), roles: ["user", "assistant"], containsRecipient: copied.includes(recipient), containsMeetingNotes: copied.includes(meetingNotes) });

  await stopApp(app);
  await record("停止应用以验证重启后的参数组合持久化");
  app = startApp();
  await waitForApp(app);
  await page.reload();
  await page.locator("#reconnect-button").click();
  await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent === "Connected", undefined, { timeout: 15_000 });
  await page.locator("#tab-prompts").click();
  await page.locator(".tool-item").filter({ hasText: "meeting_follow_up" }).click();
  await page.locator(".prompt-preset-controls select").selectOption("发布周会");
  assert.equal(await page.locator('input[name="recipient"]').inputValue(), recipient);
  assert.equal(await page.locator('input[name="meeting_notes"]').inputValue(), meetingNotes);
  await record("重启应用后使用同一浏览器上下文恢复参数组合", { profileReconnected: true, preset: "发布周会", argumentsRestored: true });

  const secondGet = page.waitForResponse((response) => response.url().endsWith("/api/prompt-workbench/meeting_follow_up/get") && response.request().method() === "POST");
  await page.getByRole("button", { name: "获取提示词内容" }).click();
  const secondResponse = await secondGet;
  const secondPayload = await secondResponse.json();
  const secondText = secondPayload.result.messages.map((message) => message.content.text).join("\n");
  assert.ok(secondText.includes(recipient) && secondText.includes(meetingNotes), "重启后重新生成内容仍包含保存的真实参数");
  await record("重启后重新生成提示词内容", { status: secondResponse.status(), containsRecipient: secondText.includes(recipient), containsMeetingNotes: secondText.includes(meetingNotes) });

  await page.locator("#explorer-tab").click();
  await page.locator("#tab-prompts").click();
  await page.locator(".tool-item").filter({ hasText: "reference_note" }).click();
  await page.getByRole("button", { name: /获取提示词内容/ }).click();
  await page.getByRole("button", { name: /在资源阅读器中打开/ }).click();
  await page.locator("#resource-reader .resource-document").getByText("keep the email concise", { exact: false }).waitFor();
  assert.match(await page.locator("#resource-reader .resource-metadata").textContent(), /example:\/\/prompt-workbench\/reference-note/);
  await record("从 resource_link 打开现有资源阅读器并读取 MCP 资源", { uri: "example://prompt-workbench/reference-note", contentVisible: true });

  await page.locator("#explorer-tab").click();
  await page.locator("#saved-profile").selectOption("");
  await page.locator("#profile-name").fill("无提示词能力的服务器");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(noPromptServer);
  await page.locator("#profile-cwd").fill(projectRoot);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => document.querySelector("#discovery-label")?.textContent?.includes("无提示词能力的服务器"), undefined, { timeout: 15_000 });
  assert.equal(await page.locator("#tool-tab-count").textContent(), "1", "提示词列举错误不会清空可用工具");
  await page.locator("#tab-prompts").click();
  assert.match(await page.locator('.catalog-empty[role="alert"]').textContent(), /无法列举此服务器的提示词模板/);
  assert.equal(await page.locator("#connection-label").textContent(), "Connected", "提示词能力错误不会把正常 MCP 连接标为失败");
  await record("验证不支持 prompts/list 的服务器仍保留工具和连接状态", { connected: true, toolCount: 1, promptCatalogErrorShown: true });

  evidence.completedAt = new Date().toISOString();
  await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(`提示词工作台浏览器冒烟通过。真实操作记录保存在 .tmp/prompt-workbench-browser-smoke.json`);
} finally {
  await stopApp(app);
  await browser?.close().catch(() => {});
  evidence.completedAt ??= new Date().toISOString();
  await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  await rm(workDirectory, { recursive: true, force: true });
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("无法分配本地测试端口");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
