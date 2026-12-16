import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const noPromptServer = resolve(projectRoot, "examples/connection-playground-server.mjs");
const appEntry = resolve(projectRoot, "src/server.ts");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const scratchRoot = resolve(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "prompt-templates-smoke-"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".cache/playwright");
const { chromium } = await import("playwright");

let app;
let browser;

function startApp() {
  const child = spawn(process.execPath, ["--import", "tsx", appEntry], {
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

async function waitForApp(child) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Studio 提前退出（${processState(child)}）：\n${child.output}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* Studio 正在启动。 */ }
    await delay(200);
  }
  throw new Error(`Studio 在 60 秒内未能启动（${processState(child)}）：\n${child.output}`);
}

function processState(child) {
  if (child.signalCode !== null) return `信号 ${child.signalCode}`;
  if (child.exitCode !== null) return `退出码 ${child.exitCode}`;
  return "仍在运行";
}

function signalProcessTree(child, signal) {
  if (process.platform === "win32") child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (child.pid !== undefined) {
    try { process.kill(-child.pid, signal); } catch { /* 进程组可能已经退出。 */ }
  }
}

async function stopApp(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await fetch(`${baseUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
  signalProcessTree(child, "SIGTERM");
  await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2500)]);
  if (child.exitCode === null && child.signalCode === null) {
    signalProcessTree(child, "SIGKILL");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(1500)]);
  }
}

try {
  app = startApp();
  await waitForApp(app);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ acceptDownloads: true });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => { window.__promptClipboard = text; } },
    });
  });
  const page = await context.newPage();
  await page.goto(baseUrl);
  await page.locator("#example-profile").click();
  await page.locator("#profile-cwd").fill(projectRoot);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent === "已连接", undefined, { timeout: 15_000 });
  assert.equal(await page.locator("#prompt-count").textContent(), "3", "真实 prompts/list 返回三个模板");

  await page.locator("#tab-prompts").click();
  const meetingPrompt = page.locator(".tool-item").filter({ hasText: "meeting_follow_up" });
  await meetingPrompt.waitFor({ state: "visible" });
  await meetingPrompt.click();
  const recipient = page.locator('input[name="recipient"]');
  const meetingNotes = page.locator('input[name="meeting_notes"]');
  const tone = page.locator('input[name="tone"]');
  assert.equal(await recipient.evaluate((input) => input.required), true, "必填参数有必填约束");
  assert.equal(await meetingNotes.evaluate((input) => input.required), true, "必填参数有必填约束");
  assert.equal(await tone.evaluate((input) => input.required), false, "选填参数可以留空");
  await recipient.fill("林然");
  await meetingNotes.fill("发布标记：周五上线 v2.4");
  await tone.fill("正式");
  await page.locator(".prompt-preset-name").fill("浏览器冒烟组合");
  await page.getByRole("button", { name: "保存组合" }).click();
  await recipient.fill("");
  await meetingNotes.fill("");
  await tone.fill("");
  await page.getByLabel("选择已保存的参数组合").selectOption("浏览器冒烟组合");
  assert.equal(await recipient.inputValue(), "林然", "参数组合可以重新载入填写值");
  assert.equal(await meetingNotes.inputValue(), "发布标记：周五上线 v2.4", "参数组合恢复会议记录");

  const meetingGet = page.waitForResponse((response) => response.url().endsWith("/api/prompt-templates/meeting_follow_up/get") && response.request().method() === "POST");
  await page.getByRole("button", { name: "生成对话" }).click();
  const meetingResponse = await meetingGet;
  assert.equal(meetingResponse.status(), 200, "真实 prompts/get 调用成功");
  const meetingResult = (await meetingResponse.json()).result;
  const meetingMessages = meetingResult.messages;
  assert.deepEqual(meetingMessages.map((message) => message.role), ["user", "assistant"], "服务器返回消息角色顺序保持不变");
  assert.ok(meetingMessages[0].content.text.includes("林然") && meetingMessages[0].content.text.includes("周五上线 v2.4"), "返回内容包含表单输入值");
  assert.equal(await page.locator(".prompt-message").count(), 2, "页面按顺序显示完整对话");
  assert.deepEqual(await page.locator(".prompt-message h3").allTextContents(), ["user", "assistant"]);

  await page.getByRole("button", { name: "复制此条消息" }).first().click();
  const singleCopy = await page.evaluate(() => window.__promptClipboard);
  assert.ok(singleCopy.includes("USER\n") && singleCopy.includes("周五上线 v2.4"), "可以按角色复制单条消息");
  await page.getByRole("button", { name: "复制 user 消息" }).click();
  const roleCopy = await page.evaluate(() => window.__promptClipboard);
  assert.ok(roleCopy.includes("USER\n") && !roleCopy.includes("ASSISTANT\n"), "按角色复制只包含该角色的消息");
  await page.getByRole("button", { name: "复制完整对话" }).click();
  const fullCopy = await page.evaluate(() => window.__promptClipboard);
  assert.ok(fullCopy.includes("林然") && fullCopy.includes("ASSISTANT\n"), "可以复制包含全部角色的对话");

  const markdownDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "下载 Markdown" }).click();
  const download = await markdownDownload;
  assert.ok(download.suggestedFilename().endsWith(".md"), "下载文件为 Markdown");
  const markdownPath = resolve(workDirectory, download.suggestedFilename());
  await download.saveAs(markdownPath);
  const markdown = await readFile(markdownPath, "utf8");
  const userHeading = markdown.indexOf("## user");
  const assistantHeading = markdown.indexOf("## assistant");
  assert.ok(userHeading >= 0 && assistantHeading > userHeading, "Markdown 保留 user、assistant 角色顺序");
  assert.ok(markdown.includes("林然") && markdown.includes("周五上线 v2.4"), "Markdown 包含服务器返回的完整消息内容");

  const projectPrompt = page.locator(".tool-item").filter({ hasText: "project_update" });
  await projectPrompt.click();
  await page.locator('input[name="project_name"]').fill("星河计划");
  await page.locator('input[name="audience"]').fill("项目赞助人");
  await page.locator('input[name="progress"]').fill("完成试点验收");
  const projectGet = page.waitForResponse((response) => response.url().endsWith("/api/prompt-templates/project_update/get") && response.request().method() === "POST");
  await page.getByRole("button", { name: "生成对话" }).click();
  const projectResponse = await projectGet;
  assert.equal(projectResponse.status(), 200, "第二个带参模板可真实调用");
  const projectText = (await projectResponse.json()).result.messages.map((message) => message.content.text).join("\n");
  assert.ok(projectText.includes("星河计划") && projectText.includes("完成试点验收"), "第二个模板返回填写的参数");

  await page.locator(".tool-item").filter({ hasText: "reference_note" }).click();
  const referenceGet = page.waitForResponse((response) => response.url().endsWith("/api/prompt-templates/reference_note/get") && response.request().method() === "POST");
  await page.getByRole("button", { name: "生成对话" }).click();
  const referenceResponse = await referenceGet;
  assert.equal(referenceResponse.status(), 200, "资源模板调用成功");
  assert.match(await page.locator(".prompt-content-label").textContent(), /会后邮件撰写要点.*text\/plain.*example:\/\//, "resource_link 显示名称、类型与 URI 元信息");
  const referenceDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "下载 Markdown" }).click();
  const referenceFile = await referenceDownload;
  const referencePath = resolve(workDirectory, referenceFile.suggestedFilename());
  await referenceFile.saveAs(referencePath);
  const referenceMarkdown = await readFile(referencePath, "utf8");
  assert.match(referenceMarkdown, /资源链接：会后邮件撰写要点.*text\/plain.*example:\/\//, "非文本资源链接按元信息导出，没有伪装为正文");
  const resourceBrowserPromise = context.waitForEvent("page");
  await page.getByRole("button", { name: /在资源浏览器中打开/ }).click();
  const resourceBrowser = await resourceBrowserPromise;
  await resourceBrowser.waitForURL(/\/resource-browser\//);
  await resourceBrowser.locator("#resource-content .resource-document").getByText("会后邮件建议", { exact: false }).waitFor();
  assert.equal(await resourceBrowser.locator("#resource-uri").textContent(), "example://prompt-workbench/reference-note", "链接资源在资源浏览器中自动打开");
  assert.equal(await resourceBrowser.locator("#resource-content .resource-mime").getAttribute("data-mime"), "text/plain", "资源浏览器显示服务器返回的 MIME 类型");
  await resourceBrowser.close();

  await page.locator("#explorer-tab").click();
  await page.locator("#saved-profile").selectOption("");
  await page.locator("#profile-name").fill("无提示词能力的服务器");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(noPromptServer);
  await page.locator("#profile-cwd").fill(projectRoot);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => document.querySelector("#discovery-label")?.textContent?.includes("无提示词能力的服务器"), undefined, { timeout: 15_000 });
  await page.locator("#tab-prompts").click();
  const unsupported = page.locator('.catalog-empty[role="alert"]');
  await unsupported.waitFor({ state: "visible" });
  assert.match(await unsupported.textContent(), /无法列举此服务器的提示词模板/);
  assert.equal(await page.locator("#connection-label").textContent(), "已连接", "提示词能力缺失不会误报为连接失败");

  console.log("提示词模板浏览器冒烟通过：真实 MCP 连接、参数提交、复制、Markdown 下载及无 prompts 能力提示均已验证。");
} finally {
  await stopApp(app);
  await browser?.close().catch(() => {});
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
