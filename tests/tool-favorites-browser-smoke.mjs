import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixtureServer = resolve(projectRoot, "examples/tool-recipes/greeting-server.mjs");
const serverId = "tool-favorites-browser-smoke";
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const scratchRoot = resolve(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "tool-favorites-browser-smoke-"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
const { chromium } = await import("playwright");
const child = spawn(process.execPath, ["--import", "tsx", resolve(projectRoot, "src/server.ts")], {
  cwd: workDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
child.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
child.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
let browser;

function signalProcessTree(target, signal) {
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* The process group may have exited. */ }
  }
}

async function request(path, { method = "GET", body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${path} 返回 HTTP ${response.status}：${JSON.stringify(payload)}`);
  return payload;
}

try {
  await waitForApp();
  const profile = {
    id: serverId,
    name: "工具收藏示例",
    transport: "stdio",
    command: process.execPath,
    args: [fixtureServer],
    cwd: projectRoot,
  };
  const connected = await request("/api/playground/connect", { method: "POST", body: { profile } });
  assert.equal(connected.state?.connected, true, "本地 stdio MCP 示例服务器已连接");
  assert.ok(connected.state?.tools.some((tool) => tool.name === "compose_greeting"), "已发现真实问候工具");

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.addInitScript((legacyId) => {
    localStorage.setItem("relay.tool-catalog.favorites", JSON.stringify([legacyId]));
  }, `${serverId}:compose_greeting`);
  await page.goto(baseUrl);
  const appTool = page.locator("#tool-list .tool-item-row").filter({ hasText: "compose_greeting" });
  await appTool.waitFor({ state: "visible" });
  const appFavoriteResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/tool-favorites") && response.request().method() === "POST",
  );
  await appTool.getByRole("button", { name: "收藏 compose_greeting" }).click();
  assert.equal((await appFavoriteResponsePromise).status(), 201, "主工具列表的星标可收藏工具");
  const appUnfavoriteResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/tool-favorites") && response.request().method() === "DELETE",
  );
  await page.locator("#tool-list .tool-item-row").filter({ hasText: "compose_greeting" })
    .getByRole("button", { name: "取消收藏 compose_greeting" }).click();
  assert.ok((await appUnfavoriteResponsePromise).ok(), "主工具列表的星标可取消收藏");

  const migrationResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/tool-favorites") && response.request().method() === "POST",
  );
  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator("#tool-catalog-search").fill("compose_greeting");
  const catalogItem = page.locator(".tool-catalog-item").filter({ hasText: "compose_greeting" });
  await catalogItem.waitFor({ state: "visible" });

  const migrationResponse = await migrationResponsePromise;
  assert.equal(migrationResponse.status(), 201, "旧版浏览器收藏会迁移到应用收藏列表");
  assert.equal((await request("/api/tool-favorites")).favorites[0].toolName, "compose_greeting");
  assert.equal(await page.evaluate(() => localStorage.getItem("relay.tool-catalog.favorites")), null, "迁移成功后清除旧版收藏记录");

  const deleteResponsePromise = page.waitForResponse((response) => response.url().endsWith("/api/tool-favorites") && response.request().method() === "DELETE");
  await catalogItem.locator(".tool-catalog-favorite").click();
  const deletedResponse = await deleteResponsePromise;
  assert.ok(deletedResponse.ok(), "收藏按钮可取消收藏");
  assert.deepEqual((await request("/api/tool-favorites")).favorites, [], "取消收藏已从持久化列表移除该工具");

  const addResponsePromise = page.waitForResponse((response) => response.url().endsWith("/api/tool-favorites") && response.request().method() === "POST");
  await catalogItem.locator(".tool-catalog-favorite").click();
  const addedResponse = await addResponsePromise;
  assert.equal(addedResponse.status(), 201, "收藏按钮将工具保存到应用收藏列表");
  assert.equal((await addedResponse.json()).favorite.serverId, serverId);
  const savedFile = resolve(workDirectory, ".tmp/tool-favorites.json");
  const diskFavorites = JSON.parse(await readFile(savedFile, "utf8"));
  assert.equal(diskFavorites[0].toolName, "compose_greeting", "收藏落盘保存于应用数据目录");

  await page.reload();
  await page.locator("#favorites-tab").click();
  const favoriteItem = page.locator(".tool-catalog-item").filter({ hasText: "compose_greeting" });
  await favoriteItem.waitFor({ state: "visible" });
  const persisted = await request("/api/tool-favorites");
  assert.equal(persisted.favorites.length, 1, "刷新后收藏仍可从应用读取");
  assert.equal(persisted.favorites[0].serverId, serverId);

  await favoriteItem.locator(".tool-catalog-item-main").click();
  const form = page.locator("#tool-catalog-detail .tool-catalog-input-form");
  await form.waitFor({ state: "visible" });
  await form.locator('[data-field="name"]').fill("Mira");
  await form.locator('[data-field="style"]').selectOption("formal");
  const callResponsePromise = page.waitForResponse((response) => response.url().endsWith(`/api/tool-catalog/${serverId}/compose_greeting/call`));
  await form.locator(".tool-catalog-run-actions button[type=submit]").click();
  const callResponse = await callResponsePromise;
  assert.ok(callResponse.ok(), `从首页收藏进入的工具表单调用成功，HTTP ${callResponse.status()}`);
  const call = await callResponse.json();
  assert.deepEqual(call.request.params.arguments, { name: "Mira", style: "formal" });
  assert.equal(call.result.structuredContent.greeting, "Good day, Mira.", "示例 MCP 服务器返回真实调用结果");

  await request(`/api/playground/disconnect/${serverId}`, { method: "POST", body: {} });
  await page.reload();
  await page.locator("#favorites-tab").click();
  const unavailable = page.locator(".tool-catalog-unavailable").filter({ hasText: "compose_greeting" });
  await unavailable.waitFor({ state: "visible" });
  assert.match(await unavailable.textContent(), /服务器未连接，连接后可打开调用表单/, "服务器不可用时收藏项显示清晰状态");
  console.log("工具收藏浏览器冒烟通过：添加、取消、落盘恢复、首页导航、服务器离线状态及真实 stdio 工具调用均已验证。");
} finally {
  await browser?.close().catch(() => {});
  if (child.exitCode === null) {
    await request(`/api/playground/disconnect/${serverId}`, { method: "POST", body: {} }).catch(() => {});
    signalProcessTree(child, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree(child, "SIGKILL");
  }
  await rm(workDirectory, { recursive: true, force: true });
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`应用提前退出：\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* HTTP listener is still starting. */ }
    await delay(200);
  }
  throw new Error(`应用未能启动：\n${appOutput}`);
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("无法为收藏冒烟测试选择本地端口");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
