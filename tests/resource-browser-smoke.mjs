import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const guideFile = resolve(projectRoot, "examples/resource-browser/docs/入门指南.md");
const externalBaseUrl = process.env.RESOURCE_BROWSER_BASE_URL;
const port = externalBaseUrl ? undefined : await availablePort();
const baseUrl = externalBaseUrl ?? `http://127.0.0.1:${port}`;
const scratchRoot = resolve(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "resource-browser-smoke-"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".cache/playwright");
const { chromium } = await import("playwright");
const child = externalBaseUrl ? undefined : spawn(process.execPath, [
    "--import", "tsx", "src/server.ts", "--resource-browser-demo", "--port", String(port),
  ], {
    cwd: projectRoot,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
let appOutput = "";
child?.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
child?.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
let browser;
const originalGuide = await readFile(guideFile, "utf8");
const marker = `\n\n冒烟测试实时内容 ${Date.now()}\n`;

try {
  await waitForApp();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();

  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  assert.equal(await page.title(), "Relay · MCP 工具浏览器", "工作台标题为简体中文");
  const initialStateResponse = await page.request.get(`${baseUrl}/api/playground/state`);
  assert.ok(initialStateResponse.ok(), "应用入口启动后可读取 MCP 连接状态");
  const initialState = await initialStateResponse.json();
  assert.equal(initialState.connected, true, "资源浏览示例在应用启动时已建立真实 MCP 连接");
  assert.equal(initialState.profile?.id, "resource-browser-demo", "应用入口使用独立的资源示例服务器配置");
  const initialCatalogResponse = await page.request.get(`${baseUrl}/api/resource-browser/catalog`);
  assert.ok(initialCatalogResponse.ok(), "应用入口已挂载资源发现 API");
  const initialCatalog = await initialCatalogResponse.json();
  const initialDemoServer = initialCatalog.servers?.find((server) => server.id === "resource-browser-demo");
  assert.ok(initialDemoServer?.resources?.some((resource) => resource.uri === "docs://resource-browser/guide"), "启动连接能发现文档资源");
  assert.ok(initialDemoServer?.resourceTemplates?.some((template) => template.uriTemplate === "docs://resource-browser/people/{name}"), "启动连接能发现参数化资源模板");

  const demoProfile = page.locator("#resource-example-profile");
  await demoProfile.waitFor({ state: "visible", timeout: 15_000 });
  await demoProfile.click();
  assert.ok(await page.locator("#profile-command").inputValue(), "示例按钮已填入服务器命令");
  const connectResponsePromise = page.waitForResponse((response) => response.url().endsWith("/api/playground/connect"));
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  const connectResponse = await connectResponsePromise;
  assert.ok(connectResponse.ok(), `MCP 连接返回 HTTP ${connectResponse.status()}`);
  await page.waitForFunction(async () => {
    const response = await fetch("/api/resource-browser/catalog");
    const payload = await response.json();
    return payload.servers?.some((server) => server.resources?.length && server.resourceTemplates?.length);
  }, undefined, { timeout: 15_000 });

  await page.locator("#resource-browser-tab").click();
  await page.waitForURL(/\/resource-browser\/?$/);
  assert.equal(await page.title(), "资源浏览 · Relay", "资源浏览器标题为简体中文");
  await page.getByRole("heading", { name: "选择一项资源" }).waitFor();
  await page.locator("#resource-list").waitFor();
  const ordinary = page.locator('.resource-item[data-resource-uri="docs://resource-browser/guide"]');
  await ordinary.waitFor({ state: "visible", timeout: 15_000 });
  await page.locator("#resource-search").fill("入门指南");
  assert.equal(await page.locator(".resource-item:visible").count(), 1, "搜索会筛选资源列表");
  await ordinary.click();
  await page.locator("#resource-content").getByText("通过 MCP 服务器从本地文件读取", { exact: false }).waitFor();
  const initialContent = await page.locator("#resource-content .resource-document").allInnerTexts().then((parts) => parts.join("\n\n"));
  assert.match(initialContent, /实时读取/);

  await page.locator("#resource-copy").click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), initialContent, "复制按钮使用实际资源正文");
  const download = await downloadResource(page, 'a[data-resource-download="true"]');
  assert.equal((await readFile(download)).toString("utf8"), initialContent, "Markdown 下载内容与阅读内容一致");
  await rm(download, { force: true });

  await page.locator("#resource-search").fill("服务信息");
  const jsonResource = page.locator('.resource-item[data-resource-uri="docs://resource-browser/status"]');
  await jsonResource.waitFor({ state: "visible" });
  await jsonResource.click();
  await page.locator("#resource-content .resource-document").getByText('"transport"', { exact: false }).waitFor();
  const jsonContent = await page.locator("#resource-content .resource-document").innerText();
  assert.equal(JSON.parse(jsonContent).name, "资源浏览示例", "JSON 资源会格式化展示真实内容");
  await page.locator("#resource-copy").click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), jsonContent, "JSON 内容可复制");
  const jsonDownload = await downloadResource(page, 'a[data-resource-download="true"]');
  assert.deepEqual(JSON.parse((await readFile(jsonDownload)).toString("utf8")), JSON.parse(jsonContent), "JSON 资源可下载");
  await rm(jsonDownload, { force: true });

  await page.locator("#resource-search").fill("入门指南");
  await ordinary.click();
  await writeFile(guideFile, `${originalGuide}${marker}`, "utf8");
  await page.locator("#resource-reload").click();
  await page.locator("#resource-content").getByText(marker.trim(), { exact: false }).waitFor();
  assert.match(await page.locator("#resource-content .resource-document").innerText(), /冒烟测试实时内容/);

  const template = page.locator('.resource-item[data-resource-template="docs://resource-browser/people/{name}"]');
  await page.locator("#resource-search").fill("人物档案");
  await template.waitFor({ state: "visible" });
  await template.click();
  await page.locator('#resource-template-form [name="name"]').fill("林 /?#");
  await page.locator("#resource-read-template").click();
  await page.locator("#resource-content").getByText("林 /?#", { exact: false }).waitFor();
  const templateText = await page.locator("#resource-content .resource-document").innerText();
  assert.match(templateText, /你好，林 \/\?#！/);
  assert.match(templateText, /资源浏览示例/);
  assert.match(await page.locator("#resource-uri").innerText(), /people\//);

  await page.locator("#resource-search").fill("二进制附件");
  const binary = page.locator('.resource-item[data-resource-uri="docs://resource-browser/archive.bin"]');
  await binary.click();
  await page.locator("#resource-status").getByText(/不支持|无法预览|下载/, { exact: false }).waitFor();
  const binaryDownload = await downloadResource(page, 'a[data-resource-download="true"]');
  assert.deepEqual([...await readFile(binaryDownload)], [0, 1, 2, 3, 255], "二进制资源可下载原始字节");
  await rm(binaryDownload, { force: true });

  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator("#tool-catalog-search").fill("read_guide");
  const readGuide = page.locator(".tool-catalog-item").filter({ hasText: "read_guide" });
  await readGuide.locator(".tool-catalog-item-main").click();
  const toolCallPromise = page.waitForResponse((response) => response.url().includes("/api/tool-catalog/") && response.url().endsWith("/read_guide/call"));
  await page.locator(".tool-catalog-run-actions button[type=submit]").click();
  const toolCall = await toolCallPromise;
  assert.ok(toolCall.ok(), `工具调用返回 HTTP ${toolCall.status()}`);
  const toolPayload = await toolCall.json();
  assert.equal(toolPayload.result.content[0].text, `${originalGuide}${marker}`, "工具目录仍能读取示例服务器最新文档");

  await browser.close();
  console.log("资源浏览器冒烟测试通过：真实连接、搜索、Markdown/JSON/模板/二进制资源读取、复制下载、实时重读与工具回归均已验证。");
} finally {
  await writeFile(guideFile, originalGuide, "utf8");
  await browser?.close().catch(() => {});
  if (child && child.exitCode === null && child.signalCode === null) {
    signalProcessTree(child, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree(child, "SIGKILL");
  }
  await rm(workDirectory, { recursive: true, force: true });
}

async function downloadResource(page, selector) {
  const target = resolve(workDirectory, `download-${Date.now()}`);
  const downloadPromise = page.waitForEvent("download");
  await page.locator(selector).click();
  const download = await downloadPromise;
  await download.saveAs(target);
  return target;
}

function signalProcessTree(target, signal) {
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* 进程已退出。 */ }
  }
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      throw new Error(`应用提前退出（${processState(child)}）：\n${appOutput}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* 应用仍在启动。 */ }
    await delay(200);
  }
  throw new Error(`应用在 60 秒内未能启动（${child ? processState(child) : "外部服务仍在运行"}）：\n${appOutput}`);
}

function processState(target) {
  if (target.signalCode !== null) return `信号 ${target.signalCode}`;
  if (target.exitCode !== null) return `退出码 ${target.exitCode}`;
  return "仍在运行";
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("无法选择本地测试端口");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
