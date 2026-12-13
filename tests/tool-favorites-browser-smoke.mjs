import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixtureServer = resolve(projectRoot, "examples/tool-recipes/greeting-server.mjs");
const serverName = "工具收藏示例";
let serverId;
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const scratchRoot = resolve(projectRoot, ".tmp");
const favoriteScreenshotPath = resolve(scratchRoot, "tool-favorites-browser-smoke-favorite.png");
const favoriteCallScreenshotPath = resolve(scratchRoot, "tool-favorites-browser-smoke-call-result.png");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "tool-favorites-browser-smoke-"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
const { chromium } = await import("playwright");
let appOutput = "";
let child;
let browser;

function startApp() {
  appOutput = "";
  child = spawn(process.execPath, ["--import", "tsx", resolve(projectRoot, "src/server.ts")], {
    cwd: workDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
}

function signalProcessTree(target, signal) {
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* The process group may have exited. */ }
  }
}

async function stopApp() {
  if (!child || child.exitCode !== null) return;
  const current = child;
  signalProcessTree(current, "SIGTERM");
  await Promise.race([new Promise((resolveExit) => current.once("exit", resolveExit)), delay(2_000)]);
  if (current.exitCode === null) signalProcessTree(current, "SIGKILL");
  if (current.exitCode === null) {
    await Promise.race([new Promise((resolveExit) => current.once("exit", resolveExit)), delay(2_000)]);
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
  startApp();
  await waitForApp();
  browser = await chromium.launch({ headless: true, channel: "chromium" });
  const page = await browser.newPage();
  await page.goto(baseUrl);

  const importConfig = {
    mcpServers: {
      [serverName]: {
        command: process.execPath,
        args: [fixtureServer],
        cwd: projectRoot,
      },
    },
  };
  await page.locator("#server-import-json").fill(JSON.stringify(importConfig, null, 2));
  await page.locator("#server-import-preview").click();
  await page.waitForFunction(
    () => document.querySelector("#server-import-status")?.textContent?.includes("已预览 1 个服务器"),
    undefined,
    { timeout: 30_000 },
  );
  assert.equal(await page.locator(".server-import-item").count(), 1, "UI 预览导入的 MCP 服务器配置");
  assert.match(await page.locator(".server-import-item").textContent(), new RegExp(serverName));
  page.once("dialog", (dialog) => dialog.accept());
  const importResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/server-import/import") && response.request().method() === "POST",
  );
  await page.locator("#server-import-submit").click();
  await page.waitForFunction(
    () => document.querySelector("#server-import-status")?.textContent?.includes("导入完成：1 个服务器已连接"),
    undefined,
    { timeout: 60_000 },
  );
  const importResponse = await importResponsePromise;
  assert.ok(importResponse.ok(), "UI 导入连接配置成功");
  const imported = await importResponse.json();
  assert.equal(imported.servers.length, 1, "UI 导入一个本地 MCP 服务器");
  assert.equal(imported.servers[0].connected, true, "导入流程成功连接本地 stdio MCP 服务器");
  assert.ok(imported.servers[0].tools.some((tool) => tool.name === "compose_greeting"), "导入时已发现真实问候工具");
  serverId = imported.servers[0].id;
  assert.equal(typeof serverId, "string");
  assert.ok(serverId.length > 0, "UI 导入配置后取得服务端生成的连接 ID");
  const connected = await request("/api/playground/state");
  assert.equal(connected.connected, true, "本地 stdio MCP 示例服务器已连接");
  assert.ok(connected.tools.some((tool) => tool.name === "compose_greeting"), "已发现真实问候工具");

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

  await page.evaluate((legacyId) => {
    localStorage.setItem("relay.tool-catalog.favorites", JSON.stringify([legacyId]));
  }, `${serverId}:compose_greeting`);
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
  await request("/api/tool-form-presets", {
    method: "POST",
    body: { serverId, toolName: "compose_greeting", name: "正式问候", arguments: { name: "Mira", style: "formal" } },
  });

  await stopApp();
  startApp();
  await waitForApp();
  const persisted = await request("/api/tool-favorites");
  assert.equal(persisted.favorites.length, 1, "应用进程重启后收藏仍从同一数据目录恢复");
  assert.equal(persisted.favorites[0].serverId, serverId);

  await page.goto(baseUrl);
  const homeFavorite = page.locator("#home-favorites .home-favorite-card.unavailable").filter({ hasText: "compose_greeting" });
  await homeFavorite.waitFor({ state: "visible" });
  assert.match(await homeFavorite.innerText(), /工具收藏示例/, "首页快捷项显示所属连接名称");
  const homePresets = homeFavorite.locator("[data-home-favorite-presets]");
  await page.waitForFunction(() => {
    const select = document.querySelector("#home-favorites [data-home-favorite-presets]");
    return select instanceof HTMLSelectElement
      && !select.disabled
      && Array.from(select.options).some((option) => option.textContent === "正式问候");
  }, undefined, { timeout: 30_000 });
  await homePresets.selectOption({ label: "正式问候" });
  await page.locator("#home-favorites").screenshot({ path: favoriteScreenshotPath });
  assert.equal(await homeFavorite.locator(".home-favorite-open").textContent(), "重新连接并填入", "收藏快捷项可直接选择该工具的参数预设");
  const reconnectPromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/connections/${serverId}/connect`) && response.request().method() === "POST",
  );
  await homeFavorite.locator(".home-favorite-open").click();
  const reconnectResponse = await reconnectPromise;
  assert.ok(reconnectResponse.ok(), "应用重启后首页快捷项使用已保存配置重新连接 MCP 服务器");
  const form = page.locator("#tool-catalog-detail [data-tool-form]");
  await form.waitFor({ state: "visible" });
  assert.equal(await form.locator("[data-field=name]").count(), 1, "首页快捷项直接打开真实工具参数表单");
  await form.locator('[data-field="name"]').waitFor({ state: "visible" });
  await page.waitForFunction(() =>
    document.querySelector("#tool-catalog-detail [data-tool-preset-status]")?.textContent?.includes("已填入预设"),
  undefined, { timeout: 30_000 });
  assert.equal(await form.locator('[data-field="name"]').inputValue(), "Mira", "快捷项选中的预设自动填入真实工具表单");
  assert.equal(await form.locator('[data-field="style"]').inputValue(), "formal", "预设完整填入对应工具参数");
  await form.locator('[data-field="name"]').fill("Mira from favorite");
  const callResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-catalog/${serverId}/compose_greeting/call`) && response.request().method() === "POST",
  );
  await form.locator(".tool-catalog-run-actions button[type=submit]").click();
  const callResponse = await callResponsePromise;
  assert.ok(callResponse.ok(), `从首页收藏进入的工具表单调用成功，HTTP ${callResponse.status()}`);
  const call = await callResponse.json();
  assert.deepEqual(call.request.params.arguments, { name: "Mira from favorite", style: "formal" }, "用户可在预设填入后修改参数再调用");
  assert.equal(call.result.structuredContent.greeting, "Good day, Mira from favorite.", "示例 MCP 服务器返回真实调用结果");
  await page.locator("#tool-catalog-detail .tool-catalog-run-result")
    .getByText("Good day, Mira from favorite.", { exact: true }).waitFor();
  await page.locator("#tool-catalog-detail .tool-catalog-run-result")
    .getByText("Good day, Mira from favorite.", { exact: true })
    .screenshot({ path: favoriteCallScreenshotPath });

  await request(`/api/playground/disconnect/${serverId}`, { method: "POST", body: {} });
  await page.reload();
  const unavailableHomeFavorite = page.locator("#home-favorites .home-favorite-card.unavailable").filter({ hasText: "compose_greeting" });
  await unavailableHomeFavorite.waitFor({ state: "visible" });
  assert.match(await unavailableHomeFavorite.innerText(), /服务器未连接|暂不可用|连接后/, "首页快捷项在连接离线时显示清晰中文状态");
  await page.locator("#favorites-tab").click();
  const unavailable = page.locator(".tool-catalog-unavailable").filter({ hasText: "compose_greeting" });
  await unavailable.waitFor({ state: "visible" });
  assert.match(await unavailable.textContent(), /服务器未连接，连接后可打开调用表单/, "服务器不可用时收藏项显示清晰状态");

  const finalDeleteResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/tool-favorites") && response.request().method() === "DELETE",
  );
  await unavailable.locator(".tool-catalog-favorite").click();
  assert.ok((await finalDeleteResponsePromise).ok(), "取消收藏后从收藏目录移除工具");
  assert.deepEqual((await request("/api/tool-favorites")).favorites, [], "第二次重启前收藏列表为空");

  await stopApp();
  startApp();
  await waitForApp();
  assert.deepEqual((await request("/api/tool-favorites")).favorites, [], "取消收藏后应用重启仍恢复为空列表");
  assert.ok((await request("/api/connections")).connections.some((connection) => connection.id === serverId), "应用重启后已导入连接配置仍保留");

  await page.goto(baseUrl);
  await page.locator("#home-favorites-empty").waitFor({ state: "visible" });
  assert.equal(await page.locator("#home-favorites .home-favorite-card").count(), 0, "取消收藏后首页不再显示快捷项");
  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator("#tool-catalog-profile").selectOption(serverId);
  const catalogConnectPromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/playground/connect/add") && response.request().method() === "POST",
  );
  await page.locator("#tool-catalog-connect-button").click();
  assert.ok((await catalogConnectPromise).ok(), "取消收藏后可从普通工具目录连接已保存的配置");
  await page.locator("#tool-catalog-search").fill("compose_greeting");
  const ordinaryCatalogTool = page.locator(".tool-catalog-item").filter({ hasText: "compose_greeting" });
  await ordinaryCatalogTool.waitFor({ state: "visible" });
  await ordinaryCatalogTool.locator(".tool-catalog-item-main").click();
  const ordinaryForm = page.locator("#tool-catalog-detail [data-tool-form]");
  await ordinaryForm.locator('[data-field="name"]').fill("Mira from catalog");
  await ordinaryForm.locator('[data-field="style"]').selectOption("warm");
  const ordinaryCallResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-catalog/${serverId}/compose_greeting/call`) && response.request().method() === "POST",
  );
  await ordinaryForm.locator(".tool-catalog-run-actions button[type=submit]").click();
  const ordinaryCallResponse = await ordinaryCallResponsePromise;
  assert.ok(ordinaryCallResponse.ok(), `取消收藏后普通工具目录调用成功，HTTP ${ordinaryCallResponse.status()}`);
  const ordinaryCall = await ordinaryCallResponse.json();
  assert.deepEqual(ordinaryCall.request.params.arguments, { name: "Mira from catalog", style: "warm" }, "普通目录表单提交所填参数");
  assert.equal(ordinaryCall.result.structuredContent.greeting, "Hello, Mira from catalog!", "取消收藏不影响工具目录执行真实 MCP 工具");
  await page.locator("#tool-catalog-detail .tool-catalog-run-result").getByText("Hello, Mira from catalog!", { exact: true }).waitFor();
  console.log(`工具收藏浏览器冒烟通过：UI 导入配置、工具发现、添加/取消收藏、旧版收藏迁移、重启恢复、首页快捷项预设和真实调用、取消后的空列表重启及普通目录调用均已验证。收藏调用返回：${call.result.structuredContent.greeting}；截图：.tmp/tool-favorites-browser-smoke-favorite.png、.tmp/tool-favorites-browser-smoke-call-result.png`);
} finally {
  await browser?.close().catch(() => {});
  if (child?.exitCode === null) {
    await request(`/api/playground/disconnect/${serverId}`, { method: "POST", body: {} }).catch(() => {});
    await stopApp();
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
