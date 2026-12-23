import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const firstServer = resolve(projectRoot, "examples/connection-playground-server.mjs");
const secondServer = resolve(projectRoot, "examples/tool-recipes/server.mjs");
const fixtureDirectory = resolve(projectRoot, "examples/tool-recipes/notes");
const exampleCredential = "smoke-demo-credential";
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const scratchRoot = resolve(process.env.TMPDIR || tmpdir(), "mcp-bridge-studio-tool-catalog-smoke");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "tool-catalog-browser-smoke-"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
const { chromium } = await import("playwright");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
const child = spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts")], {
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

try {
  await waitForApp();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  const serverErrors = [];
  const apiResponses = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("response", (response) => {
    if (response.url().includes("/api/")) apiResponses.push(`${response.status()} ${new URL(response.url()).pathname}`);
    if (response.status() >= 500) serverErrors.push(`${response.status()} ${response.url()}`);
  });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseUrl });
  await page.goto(baseUrl);

  await page.locator("#profile-name").fill("Playground example");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill([
    firstServer,
    "--api-key",
    exampleCredential,
    "--token",
    exampleCredential,
    "--verbose",
    `--X-Api-Key=${exampleCredential}`,
  ].join("\n"));
  await page.locator("#profile-cwd").fill(projectRoot);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent?.includes("已连接"), undefined, { timeout: 60_000 });

  await page.locator("#saved-profile").selectOption("");
  await page.locator("#profile-name").fill("Tool recipes example");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(secondServer);
  await page.locator("#profile-cwd").fill(projectRoot);
  const saveProfileResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/connections") && response.request().method() === "POST");
  await page.locator("#save-profile").click();
  const saveProfileResponse = await saveProfileResponsePromise;
  assert.ok(saveProfileResponse.ok(), `saving the second example profile returned HTTP ${saveProfileResponse.status()}`);

  const profilesResponse = await fetch(`${baseUrl}/api/playground/profiles`);
  const profilesPayload = await profilesResponse.json();
  const firstProfile = profilesPayload.profiles.find((profile) => profile.name === "Playground example");
  const secondProfile = profilesPayload.profiles.find((profile) => profile.name === "Tool recipes example");
  assert.ok(firstProfile, "the credential-bearing example server profile remains saved");
  assert.ok(secondProfile, "the second example server profile is saved");

  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  assert.equal(await page.locator("#tool-catalog-export").isDisabled(), false, "an empty catalog can be exported to show that no services are connected");
  try {
    await page.waitForFunction(
      (profileId) => Array.from(document.querySelector("#tool-catalog-profile").options)
        .some((option) => option.value === profileId),
      secondProfile.id,
    );
  } catch (error) {
    const state = await page.evaluate(() => ({
      notice: document.querySelector("#tool-catalog-notice")?.textContent,
      profiles: Array.from(document.querySelector("#tool-catalog-profile")?.options ?? [], (option) => ({
        value: option.value,
        label: option.textContent,
      })),
    }));
    throw new Error(`${error.message}\nCatalog refresh diagnostic: ${JSON.stringify({
      state,
      apiResponses,
      pageErrors,
      consoleErrors,
      serverErrors,
      appOutput: appOutput.slice(-4000).replaceAll(exampleCredential, "[REDACTED]"),
    }, null, 2)}`);
  }
  await page.locator("#tool-catalog-profile").selectOption(secondProfile.id);
  await page.locator("#tool-catalog-connect-button").click();
  await page.waitForFunction(() => document.querySelector(".tool-catalog-heading p")?.textContent?.includes("2 个已连接服务器"), undefined, { timeout: 60_000 });

  const unconnectedProfileResponse = await fetch(`${baseUrl}/api/playground/profiles`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      profile: { id: "offline-profile", name: "离线示例服务", transport: "stdio", command: process.execPath, args: [] },
    }),
  });
  assert.equal(unconnectedProfileResponse.status, 200, "an unconnected profile can be saved alongside live sessions");
  await page.locator("#tool-catalog-refresh").click();
  await page.waitForFunction(() => document.querySelector(".tool-catalog-heading p")?.textContent?.includes("离线示例服务；这些服务未纳入导出"));

  const catalogResponse = await fetch(`${baseUrl}/api/tool-catalog`);
  const catalog = await catalogResponse.json();
  assert.ok(catalog.tools.some((tool) => tool.serverId === secondProfile.id && tool.name === "read_notes_directory"), "the catalog combines tools from both live sessions");
  assert.ok(catalog.tools.some((tool) => tool.name === "greet"), "the first live session remains connected");

  const markdownDownloadPromise = page.waitForEvent("download");
  await page.locator("#tool-catalog-export").click();
  const markdownDownload = await markdownDownloadPromise;
  assert.equal(markdownDownload.suggestedFilename(), "MCP工具目录.md");
  const markdownPath = await markdownDownload.path();
  assert.ok(markdownPath, "the catalog export is available as a downloaded file");
  const markdown = await readFile(markdownPath, "utf8");
  assert.match(markdown, /# MCP 服务器工具目录/);
  assert.match(markdown, /^## `Playground example`$/m);
  assert.match(markdown, /^## `Tool recipes example`$/m);
  assert.match(markdown, /^### `greet`$/m);
  assert.match(markdown, /^### `read_notes_directory`$/m);
  assert.match(markdown, /read_notes_directory/);
  assert.match(markdown, /读取目录中的 Markdown 笔记/);
  assert.match(markdown, /directory.*string，必填.*示例笔记目录路径/);
  assert.match(markdown, /^## 未连接服务$/m);
  assert.match(markdown, /- 离线示例服务/);

  const clientConfigStatus = page.locator("#tool-catalog-client-config-status");
  await page.waitForFunction(() => document.querySelector("#tool-catalog-client-config-status")?.textContent?.includes("配置已生成"));
  const mcpServersPreview = await page.locator("#tool-catalog-client-config-preview").textContent();
  const mcpServersConfig = JSON.parse(mcpServersPreview);
  assert.ok(mcpServersConfig.mcpServers["Tool recipes example"], "the catalog previews mcpServers configuration for the selected server");
  const configCopyButton = page.locator("#tool-catalog-client-config-copy");
  await configCopyButton.click();
  await page.getByRole("button", { name: "已复制", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), mcpServersPreview, "copy preserves the full JSON preview");

  await page.locator("#tool-catalog-client-config-format").selectOption("servers");
  await page.waitForFunction(() => document.querySelector("#tool-catalog-client-config-status")?.textContent?.includes("配置已生成"));
  const serversPreview = await page.locator("#tool-catalog-client-config-preview").textContent();
  const serversConfig = JSON.parse(serversPreview);
  assert.equal(serversConfig.servers["Tool recipes example"].type, "stdio", "the servers format includes its transport type");
  const clientConfigDownloadPromise = page.waitForEvent("download");
  await page.locator("#tool-catalog-client-config-download").click();
  const clientConfigDownload = await clientConfigDownloadPromise;
  assert.equal(clientConfigDownload.suggestedFilename(), "mcp-client-config-servers.json");
  const clientConfigPath = await clientConfigDownload.path();
  assert.ok(clientConfigPath, "the client config is available as a downloaded file");
  assert.equal(await readFile(clientConfigPath, "utf8"), serversPreview, "download preserves the full JSON preview");

  await page.locator("#tool-catalog-profile").selectOption(firstProfile.id);
  await page.waitForFunction(() => document.querySelector("#tool-catalog-client-config-status")?.textContent?.includes("配置已生成"));
  const redactedConfig = await page.locator("#tool-catalog-client-config-preview").textContent();
  assert.ok(!redactedConfig.includes(exampleCredential), "the client config preview never exposes saved connection credentials");
  assert.match(redactedConfig, /请在本机填写/);
  assert.match(await clientConfigStatus.textContent(), /配置已生成/);
  assert.match(await page.locator("#tool-catalog-client-config-hints").textContent(), /已将命令参数中疑似令牌或密钥替换为占位符/);
  assert.match(await page.locator("#tool-catalog-client-config-hints").textContent(), /工作目录和脚本路径/);
  await page.locator("#tool-catalog-profile").selectOption(secondProfile.id);
  await page.waitForFunction(() => document.querySelector("#tool-catalog-client-config-status")?.textContent?.includes("配置已生成"));

  await page.locator('#tool-catalog-filters [data-filter="all"]').click();
  await page.locator("#tool-catalog-search").fill("read_notes_directory");
  assert.equal(await page.locator(".tool-catalog-item").count(), 1, "searching by the complete tool name shows one match");
  assert.match(await page.locator("#tool-catalog-result-status").textContent(), /显示 1 个工具，共 \d+ 个/, "the result status reports the single name match");
  await page.locator("#tool-catalog-search").fill("索引");
  const indexTools = page.locator(".tool-catalog-item");
  assert.equal(await indexTools.count(), 1, "a distinctive description term shows one match");
  assert.equal(await indexTools.first().locator("strong").textContent(), "write_markdown_index", "the description term matches the index tool");
  await page.locator("#tool-catalog-search").fill("definitely-no-tool-match");
  assert.equal(await page.locator(".tool-catalog-item").count(), 0, "an unknown search term shows no tool matches");
  assert.match(await page.locator("#tool-catalog-list .tool-catalog-empty").textContent(), /没有符合/, "the empty search state explains that no tools match");
  assert.match(await page.locator("#tool-catalog-result-status").textContent(), /没有符合当前条件的工具/, "the result status reports that no tools match");
  await page.locator("#tool-catalog-search").fill("read notes");
  const readTool = page.locator(".tool-catalog-item").filter({ hasText: "read_notes_directory" });
  assert.match(await readTool.locator(".tool-catalog-item-parameters").textContent(), /directory（必填）.*示例笔记目录路径/);
  await readTool.locator(".tool-catalog-item-main").click();
  await page.locator("#tool-catalog-detail h3").getByText("read_notes_directory", { exact: true }).waitFor();
  const directoryField = page.locator('#tool-catalog-detail [data-field="directory"]');
  assert.equal(await directoryField.count(), 1, "the detail view renders the directory parameter");
  assert.equal(await directoryField.getAttribute("data-kind"), "string", "the directory parameter uses a string control");
  assert.match(await page.locator("#tool-catalog-detail .tool-catalog-field-help").textContent(), /示例笔记目录路径/, "the directory parameter explains its expected value");
  const readToolDetail = await page.locator("#tool-catalog-detail").textContent();
  assert.match(readToolDetail, /directory/);
  assert.match(readToolDetail, /读取目录中的 Markdown 笔记/);
  assert.match(readToolDetail, /示例笔记目录路径/);
  assert.match(readToolDetail, /必填/);
  assert.ok(await page.locator(".tool-catalog-example").count(), "the detail view provides practical argument examples");
  assert.equal(await page.locator("[data-call-snippets]").isVisible(), false, "reusable snippets are shown after a successful call");
  const favoriteResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/tool-favorites") && response.request().method() === "POST");
  await page.locator(".tool-catalog-detail-favorite").click();
  const favoriteResponse = await favoriteResponsePromise;
  assert.equal(favoriteResponse.status(), 201, "the catalog tool is persisted as a favorite");
  await page.locator('.tool-catalog-detail-favorite[aria-pressed="true"]').waitFor();
  await page.locator('#tool-catalog-filters [data-filter="favorites"]').click();
  await page.locator(".tool-catalog-item").waitFor({ state: "visible" });
  assert.equal(await page.locator(".tool-catalog-item").count(), 1, "favorites filter shows the favorited tool");
  await page.locator('#tool-catalog-filters [data-filter="all"]').click();
  const detailUnfavoriteResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/tool-favorites") && response.request().method() === "DELETE");
  await page.locator(".tool-catalog-detail-favorite").click();
  assert.ok((await detailUnfavoriteResponsePromise).ok(), "the catalog tool detail can remove a favorite");
  await page.locator('.tool-catalog-detail-favorite[aria-pressed="false"]').waitFor();

  await page.locator('#tool-catalog-detail [data-field="directory"]').fill(fixtureDirectory);
  const callResponsePromise = page.waitForResponse((response) => response.url().includes(`/api/tool-catalog/${encodeURIComponent(secondProfile.id)}/read_notes_directory/call`));
  await page.locator(".tool-catalog-run-actions button[type=submit]").click();
  const callResponse = await callResponsePromise;
  assert.ok(callResponse.ok(), `catalog tool call returned HTTP ${callResponse.status()}`);
  const call = await callResponse.json();
  assert.equal(call.result.structuredContent.notes.length, 2, "the second server returned real Markdown notes through the bridge");
  assert.match(call.result.structuredContent.notes[0].content, /本地笔记工作流/);
  await page.locator(".tool-catalog-run-result [data-call-content] .output-text").getByText("本地笔记工作流").waitFor();
  await page.locator("[data-call-snippets]").waitFor({ state: "visible" });
  assert.match(await page.locator("[data-snippet-connection]").textContent(), /stdio/i);
  const catalogSnippets = {
    python: await page.locator("#tool-catalog-python-snippet").textContent(),
    typescript: await page.locator("#tool-catalog-typescript-snippet").textContent(),
  };
  assertSnippets(catalogSnippets, "read_notes_directory", call.request.params.arguments, secondServer);
  assert.deepEqual(call.request.params.arguments, { directory: fixtureDirectory });
  for (const [language, code] of Object.entries(catalogSnippets)) {
    const card = page.locator(".tool-catalog-snippet-card").filter({ has: page.locator(`[data-snippet-language="${language}"]`) });
    const copied = card.getByRole("button", { name: "已复制", exact: true }).waitFor();
    await card.getByRole("button", { name: "复制", exact: true }).click();
    await copied;
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), code, `catalog ${language} copy preserves the complete example`);
  }

  await page.locator('#tool-catalog-filters [data-filter="recent"]').click();
  assert.equal(await page.locator(".tool-catalog-item").count(), 1, "the just-run tool appears in Recent");
  await page.locator('#tool-catalog-filters [data-filter="all"]').click();
  await page.locator("#tool-catalog-search").fill("greeting");
  const greetTool = page.locator(".tool-catalog-item").filter({ hasText: "Playground example" });
  await greetTool.locator(".tool-catalog-item-main").click();
  await page.locator("#tool-catalog-detail h3").getByText("greet", { exact: true }).waitFor();
  assert.equal(await page.locator('#tool-catalog-detail [data-field="name"]').count(), 1, "the detail view shows the required name input");
  assert.equal(await page.locator("#tool-catalog-detail .optional").count(), 2, "the detail view explains optional inputs");
  const sdkPreview = page.locator("#tool-catalog-detail .tool-catalog-sdk-preview");
  await sdkPreview.waitFor({ state: "visible" });
  assert.match(await sdkPreview.locator(".tool-catalog-sdk-connection").textContent(), /stdio/i);
  await assertCatalogSdkSnippet(page, "python", /session\.call_tool\("greet", arguments=\{"name": "Ada", "tone": "friendly", "excited": False\}\)/, "the initial Python SDK example uses the schema example and defaults");
  await assertCatalogSdkSnippet(page, "typescript", /client\.callTool\(\{ name: "greet", arguments: \{[\s\S]*"name": "Ada",[\s\S]*"tone": "friendly",[\s\S]*"excited": false[\s\S]*\} \}\);/, "the initial TypeScript SDK example uses the schema example and defaults");
  await page.locator(".tool-catalog-run-actions").getByRole("button", { name: "在工具浏览器中打开", exact: true }).click();
  await page.locator("#tool-view").waitFor({ state: "visible" });
  await page.locator("#selected-name").getByText("greet", { exact: true }).waitFor();
  await page.locator("#field-name").fill("Ada");
  const explorerCallPromise = page.waitForResponse((response) => response.url().includes("/api/playground/tools/greet/call"));
  await page.locator("#run-button").click();
  const explorerCall = await explorerCallPromise;
  assert.ok(explorerCall.ok(), `Explorer call returned HTTP ${explorerCall.status()}`);
  const explorerPayload = await explorerCall.json();
  assert.equal(explorerPayload.result.structuredContent.greeting, "Hello, Ada.", "Open in Explorer hands the selected tool to the existing execution flow");
  await page.locator("#tool-snippet-export").waitFor({ state: "visible" });
  assert.match(await page.locator("#snippet-connection-description").textContent(), /stdio/i);
  const snippetCode = page.locator("#tool-snippet-code");
  const explorerSnippets = {
    python: await snippetCode.textContent(),
  };
  await page.locator('#tool-snippet-export [data-snippet-language="typescript"]').click();
  explorerSnippets.typescript = await snippetCode.textContent();
  assertSnippets(explorerSnippets, "greet", explorerPayload.request.params.arguments, firstServer, [
    firstServer,
    "--api-key",
    "<填写连接凭据>",
    "--token",
    "<填写连接凭据>",
    "--verbose",
    "--X-Api-Key=<填写连接凭据>",
  ]);
  for (const [language, code] of Object.entries(explorerSnippets)) {
    assert.ok(!code.includes(exampleCredential), `${language} hides connection credentials`);
    assert.match(code, /--api-key/);
    assert.match(code, /--X-Api-Key/);
    assert.match(code, /填写连接凭据/);
    await page.locator(`#tool-snippet-export [data-snippet-language="${language}"]`).click();
    assert.equal(await page.locator(`#tool-snippet-export [data-snippet-language="${language}"]`).getAttribute("aria-selected"), "true");
    const copyButton = page.locator("#copy-tool-snippet");
    await page.waitForFunction(() => document.querySelector("#copy-tool-snippet")?.textContent?.includes("复制示例"));
    const copyFeedback = page.waitForFunction(() => {
      const status = document.querySelector("#copy-tool-snippet")?.textContent ?? "";
      return status.includes("已复制") || status.includes("复制失败");
    });
    await copyButton.click();
    await copyFeedback;
    assert.match(await copyButton.textContent(), /已复制/, `Explorer ${language} copy succeeds`);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), code, `Explorer ${language} copy preserves the complete example`);
  }

  let releaseStaleCatalogResponse;
  const staleCatalogResponseRelease = new Promise((resolveRelease) => {
    releaseStaleCatalogResponse = resolveRelease;
  });
  let signalStaleCatalogRequestCaptured;
  const staleCatalogRequestCaptured = new Promise((resolveCaptured) => {
    signalStaleCatalogRequestCaptured = resolveCaptured;
  });
  let signalFreshCatalogResponseFulfilled;
  const freshCatalogResponseFulfilled = new Promise((resolveFulfilled) => {
    signalFreshCatalogResponseFulfilled = resolveFulfilled;
  });
  let catalogRequestCount = 0;
  await page.route(`${baseUrl}/api/tool-catalog`, async (route) => {
    const requestNumber = ++catalogRequestCount;
    const response = await route.fetch();
    if (requestNumber === 1) {
      const stalePayload = await response.json();
      signalStaleCatalogRequestCaptured(route.request());
      await staleCatalogResponseRelease;
      await route.fulfill({ response, body: JSON.stringify(stalePayload) });
      return;
    }
    await route.fulfill({ response });
    if (requestNumber === 2) signalFreshCatalogResponseFulfilled();
  });

  await page.locator("#tool-catalog-tab").click();
  const staleCatalogRequest = await staleCatalogRequestCaptured;
  const disconnectResponse = await fetch(`${baseUrl}/api/playground/disconnect/${encodeURIComponent(secondProfile.id)}`, {
    method: "POST",
  });
  assert.equal(disconnectResponse.status, 200, "the second MCP server can be disconnected during a catalog refresh");
  await page.locator("#favorites-tab").click();
  await freshCatalogResponseFulfilled;
  await page.waitForFunction(() => !document.querySelector("#tool-catalog-refresh").disabled);
  await page.locator('#tool-catalog-filters [data-filter="all"]').click();
  await page.locator("#tool-catalog-search").fill("");
  assert.equal(
    await page.locator("#tool-catalog-list .tool-catalog-item").filter({ hasText: "read_notes_directory" }).count(),
    0,
    "the latest catalog refresh removes tools from the disconnected server",
  );
  const freshToolCount = await page.locator("#tool-catalog-count").textContent();
  const staleCatalogBrowserResponsePromise = page.waitForResponse((response) =>
    response.request() === staleCatalogRequest && response.status() === 200);
  releaseStaleCatalogResponse();
  const staleCatalogBrowserResponse = await staleCatalogBrowserResponsePromise;
  await staleCatalogBrowserResponse.finished();
  await page.evaluate(() => new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
  assert.equal(await page.locator("#tool-catalog-count").textContent(), freshToolCount, "a late catalog response cannot restore a disconnected server's tools");
  assert.equal(
    await page.locator("#tool-catalog-list .tool-catalog-item").filter({ hasText: "read_notes_directory" }).count(),
    0,
    "the late response does not restore the disconnected server's tool in the visible catalog",
  );

  assert.deepEqual(pageErrors, [], "the workspace has no uncaught browser errors");
  assert.deepEqual(consoleErrors, [], "the workspace has no browser console errors");
  assert.deepEqual(serverErrors, [], "the workspace has no HTTP 5xx responses");
  await browser.close();
  console.log("工具目录浏览器冒烟测试通过，已连接两个真实 MCP 示例服务器，完成搜索、收藏、目录调用与工具浏览器调用，并核对 Python、TypeScript 示例、连接凭据遮蔽、剪贴板内容及零浏览器错误/HTTP 5xx。");
} finally {
  await browser?.close().catch(() => {});
  if (child.exitCode === null) {
    signalProcessTree(child, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree(child, "SIGKILL");
  }
  await rm(workDirectory, { recursive: true, force: true });
  await rmdir(scratchRoot).catch(() => {});
}

function assertSnippets(snippets, toolName, args, server, sanitizedServerArguments = [server]) {
  const pythonCall = snippets.python.match(/session\.call_tool\((.+?), arguments=([^\n]+)\)/);
  const pythonServerArguments = snippets.python.match(/\bargs=(\[[^\n]*?\])(?:,|\))/);
  const typescriptCall = snippets.typescript.match(/client\.callTool\(\{\s*name: (.+?), arguments: ([\s\S]*?)\s*\}\);/);
  const typescriptServerArguments = snippets.typescript.match(/\bargs:\s*(\[[\s\S]*?\])(?=,\s*cwd|\s*\}\))/);
  assert.ok(pythonCall, "Python calls the tool with the actual arguments");
  assert.ok(typescriptCall, "TypeScript calls the tool with the actual arguments");
  assert.equal(JSON.parse(pythonCall[1]), toolName);
  assert.deepEqual(parsePythonValue(pythonCall[2]), args, "Python reproduces the actual call arguments");
  assert.equal(JSON.parse(typescriptCall[1]), toolName);
  assert.deepEqual(JSON.parse(typescriptCall[2]), args, "TypeScript reproduces the actual call arguments");
  assert.ok(pythonServerArguments, "Python preserves the current connection arguments");
  assert.ok(typescriptServerArguments, "TypeScript preserves the current connection arguments");
  assert.deepEqual(JSON.parse(pythonServerArguments[1]), sanitizedServerArguments, "Python redacts secrets and preserves adjacent flags");
  assert.deepEqual(JSON.parse(typescriptServerArguments[1]), sanitizedServerArguments, "TypeScript redacts secrets and preserves adjacent flags");
  for (const code of Object.values(snippets)) {
    assert.ok(code.includes(JSON.stringify(process.execPath)), "the current connection command is preserved");
    assert.ok(code.includes(JSON.stringify(server)), "the current MCP server arguments are preserved");
    assert.ok(code.includes(JSON.stringify(projectRoot)), "the current connection working directory is preserved");
    assert.match(code, /stdio/);
  }
}

function parsePythonValue(value) {
  if (value === "None") return null;
  if (value === "True") return true;
  if (value === "False") return false;
  if (value.startsWith("\"")) return JSON.parse(value);
  if (value.startsWith("[")) return value.slice(1, -1).split(", ").map(parsePythonValue);
  if (value.startsWith("{")) {
    return Object.fromEntries(value.slice(1, -1).split(", ").map((entry) => {
      const separator = entry.indexOf(": ");
      return [JSON.parse(entry.slice(0, separator)), parsePythonValue(entry.slice(separator + 2))];
    }));
  }
  return Number(value);
}

async function assertCatalogSdkSnippet(page, language, expectedPattern, message) {
  const preview = page.locator("#tool-catalog-detail .tool-catalog-sdk-preview");
  const languageControl = preview.locator("[data-sdk-snippet-language]");
  const code = preview.locator(".tool-catalog-sdk-code");
  await languageControl.selectOption(language);
  await page.waitForFunction((selectedLanguage) => {
    const selected = document.querySelector("#tool-catalog-detail [data-sdk-snippet-language]")?.value;
    const snippet = document.querySelector("#tool-catalog-detail .tool-catalog-sdk-code")?.textContent ?? "";
    return selected === selectedLanguage && (selectedLanguage === "python" ? snippet.includes("session.call_tool") : snippet.includes("client.callTool"));
  }, language, { timeout: 15_000 });
  const snippet = await code.textContent();
  assert.match(snippet, expectedPattern, message);
  const copyButton = preview.getByRole("button", { name: "复制示例", exact: true });
  assert.equal(await copyButton.isDisabled(), false, `${language} SDK example is available to copy`);
  const copied = preview.getByRole("button", { name: "已复制", exact: true }).waitFor();
  await copyButton.click();
  await copied;
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), snippet, `${language} SDK copy preserves the complete example`);
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Node app exited early:\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* The app is still starting. */ }
    await delay(200);
  }
  throw new Error(`Node app did not become ready:\n${appOutput}`);
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("Could not choose a local smoke-test port");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
