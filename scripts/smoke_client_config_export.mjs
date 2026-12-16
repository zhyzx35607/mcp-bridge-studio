import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scratchRoot = path.resolve(process.env.TMPDIR || tmpdir());
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(path.join(scratchRoot, "client-config-export-smoke-"));
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
const { chromium } = await import("playwright");

const child = spawn(process.execPath, ["--import", tsxLoader, path.join(projectRoot, "src/server.ts"), "--port", "0"], {
  cwd: workDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: "0" },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
let childError;
child.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
child.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
child.on("error", (error) => { childError = error; });

let browser;
let context;

function isChildRunning() {
  return child.exitCode === null && child.signalCode === null;
}

function stopProcessTree(signal) {
  if (process.platform === "win32") {
    child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (child.pid !== undefined) {
    try { process.kill(-child.pid, signal); } catch {}
  }
}

async function waitForChildExit(timeoutMs) {
  if (!isChildRunning()) return;
  await Promise.race([
    new Promise((resolveExit) => child.once("exit", resolveExit)),
    delay(timeoutMs),
  ]);
}

async function startApp() {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (childError) throw new Error(`Could not start the Node app: ${childError.message}`);
    if (!isChildRunning()) throw new Error(`Node app exited early:\n${appOutput}`);
    const match = appOutput.match(/MCP Connection Playground: (http:\/\/127\.0\.0\.1:\d+)/);
    if (match) return match[1];
    await delay(200);
  }
  throw new Error(`Node app did not become ready:\n${appOutput}`);
}

function exportUrl(origin, connectionId, client) {
  return `${origin}/api/connections/${encodeURIComponent(connectionId)}/export?client=${encodeURIComponent(client)}`;
}

function assertExport(exported, expected) {
  assert.equal(exported.client, expected.client);
  assert.equal(exported.filename, expected.filename);
  assert.deepEqual(JSON.parse(exported.content), expected.config);
}

async function waitForExportResponse(page, url) {
  const response = await page.waitForResponse((candidate) =>
    candidate.url() === url && candidate.request().method() === "GET");
  assert.equal(response.status(), 200, `GET ${url} returns HTTP 200`);
  return response.json();
}

async function waitForPanelExport(panel, expected) {
  await panel.locator(".saved-connection-export-content").waitFor({ state: "visible" });
  assert.equal(await panel.locator(".saved-connection-export-filename").textContent(), expected.filename);
  const content = await panel.locator(".saved-connection-export-content").textContent();
  assert.deepEqual(JSON.parse(content), expected.config);
  return content;
}

async function assertPublicProfileHidesSecret(page, secretKey, secretValue) {
  const result = await page.evaluate(async () => {
    const response = await fetch("/api/connections");
    return { status: response.status, payload: await response.json() };
  });
  assert.equal(result.status, 200, "the public saved-profile API succeeds");
  const serializedProfiles = JSON.stringify(result.payload);
  assert.equal(serializedProfiles.includes(secretValue), false, "the public saved-profile API omits credential values");
  for (const profile of result.payload.connections) {
    assert.equal(Object.hasOwn(profile, secretKey), false, `the public profile omits ${secretKey}`);
  }
}

try {
  const origin = await startApp();
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ acceptDownloads: true });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const serverErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    if (response.url().startsWith(`${origin}/`) && response.status() >= 500) {
      serverErrors.push(`${response.status()} ${response.url()}`);
    }
  });

  const initialProfilesResponse = page.waitForResponse((response) =>
    response.url() === `${origin}/api/connections` && response.request().method() === "GET");
  await page.goto(origin);
  assert.equal((await initialProfilesResponse).status(), 200, "the initial public saved-profile request succeeds");

  const stdio = {
    name: "Client config export stdio smoke",
    transport: "stdio",
    command: process.execPath,
    args: ["--client-config-export-smoke", "argument with spaces"],
    cwd: workDirectory,
  };
  const stdioSecret = "client-config-export-stdio-secret";
  const stdioSaved = await saveProfileThroughUi(page, origin, stdio);
  assert.ok(stdioSaved.id, "the UI save flow returns a persisted stdio profile id");
  const stdioSecretResult = await saveSecret(page, stdioSaved.id, { env: { SMOKE_TOKEN: stdioSecret } });
  assert.equal(stdioSecretResult.status, 200, "saving a stdio environment credential succeeds");
  assert.equal(stdioSecretResult.payload.connection.env, undefined, "the credential-save response does not expose the environment credential");
  await assertPublicProfileHidesSecret(page, "env", stdioSecret);

  const stdioRow = page.locator(`.saved-connection-row[data-connection-id="${stdioSaved.id}"]`);
  const stdioInitialConfig = {
    mcpServers: {
      [stdio.name]: {
        command: stdio.command,
        args: stdio.args,
        cwd: stdio.cwd,
        env: { SMOKE_TOKEN: stdioSecret },
      },
    },
  };
  const stdioInitialUrl = exportUrl(origin, stdioSaved.id, "claude-desktop");
  const stdioInitialResponse = page.waitForResponse((response) =>
    response.url() === stdioInitialUrl && response.request().method() === "GET");
  await stdioRow.getByRole("button", { name: "导出配置" }).click();
  const stdioInitialExport = await stdioInitialResponse.then((response) => {
    assert.equal(response.status(), 200, "Claude Desktop stdio export succeeds over GET");
    return response.json();
  });
  const stdioPanel = stdioRow.locator(".saved-connection-export-panel");
  await stdioPanel.locator(".saved-connection-export-content").waitFor({ state: "visible" });
  assertExport(stdioInitialExport, {
    client: "claude-desktop",
    filename: "claude_desktop_config.json",
    config: stdioInitialConfig,
  });
  assert.equal(await stdioPanel.locator(".saved-connection-export-warning").isVisible(), true);
  assert.match(await stdioPanel.locator(".saved-connection-export-warning").textContent(), /凭据/);

  const stdioClients = [
    { client: "cursor", filename: "mcp.json", config: stdioInitialConfig },
    {
      client: "vscode",
      filename: "mcp-config.json",
      config: {
        mcpServers: {
          [stdio.name]: { type: "stdio", ...stdioInitialConfig.mcpServers[stdio.name] },
        },
      },
    },
  ];
  for (const expected of stdioClients) {
    const url = exportUrl(origin, stdioSaved.id, expected.client);
    const responsePromise = waitForExportResponse(page, url);
    await stdioPanel.locator("select[aria-label='选择要导出的 MCP 客户端配置格式']").selectOption(expected.client);
    const exported = await responsePromise;
    assertExport(exported, expected);
    assert.deepEqual(JSON.parse(await stdioPanel.locator(".saved-connection-export-content").textContent()), expected.config);
  }

  await stdioRow.locator(".saved-connection-edit").click();
  const stdioUpdated = {
    ...stdio,
    args: [...stdio.args, "--saved-settings-updated"],
  };
  await page.locator("#profile-args").fill(stdioUpdated.args.join("\n"));
  const stdioSaveResponsePromise = page.waitForResponse((response) =>
    response.url() === `${origin}/api/connections` && response.request().method() === "POST");
  await page.locator("#save-profile").click();
  const stdioUpdateResponse = await stdioSaveResponsePromise;
  assert.equal(stdioUpdateResponse.status(), 200, "saving changed stdio settings through the UI succeeds");
  const stdioUpdatePayload = await stdioUpdateResponse.json();
  assert.deepEqual(stdioUpdatePayload.connection.args, stdioUpdated.args);
  assert.equal(stdioUpdatePayload.connection.env, undefined, "the UI save response still omits the credential");

  const vscodeUpdatedExpected = {
    client: "vscode",
    filename: "mcp-config.json",
    config: {
      mcpServers: {
        [stdio.name]: {
          type: "stdio",
          command: stdioUpdated.command,
          args: stdioUpdated.args,
          cwd: stdioUpdated.cwd,
          env: { SMOKE_TOKEN: stdioSecret },
        },
      },
    },
  };
  const stdioRefreshUrl = exportUrl(origin, stdioSaved.id, "vscode");
  const stdioRefreshPromise = waitForExportResponse(page, stdioRefreshUrl);
  await stdioPanel.getByRole("button", { name: "重新生成" }).click();
  const stdioRefreshedExport = await stdioRefreshPromise;
  assertExport(stdioRefreshedExport, vscodeUpdatedExpected);
  const refreshedStdioContent = await waitForPanelExport(stdioPanel, vscodeUpdatedExpected);
  assert.equal(refreshedStdioContent, stdioRefreshedExport.content, "the refreshed preview matches the saved profile returned by the API");

  await stdioPanel.getByRole("button", { name: "复制配置内容" }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), stdioRefreshedExport.content, "the UI copy action places the generated config on the clipboard");
  const stdioDownloadPromise = page.waitForEvent("download");
  await stdioPanel.getByRole("button", { name: "下载文件" }).click();
  const stdioDownload = await stdioDownloadPromise;
  assert.equal(stdioDownload.suggestedFilename(), "mcp-config.json");
  const stdioDownloadedPath = path.join(workDirectory, stdioDownload.suggestedFilename());
  await stdioDownload.saveAs(stdioDownloadedPath);
  assert.equal(await readFile(stdioDownloadedPath, "utf8"), `${stdioRefreshedExport.content}\n`, "the downloaded file contains the refreshed preview");
  await assertPublicProfileHidesSecret(page, "env", stdioSecret);

  const http = {
    name: "Client config export HTTP smoke",
    transport: "http",
    url: "https://example.com/initial-mcp",
  };
  const httpSecret = "client-config-export-http-secret";
  const httpSaved = await saveProfileThroughUi(page, origin, http);
  assert.ok(httpSaved.id, "the UI save flow returns a persisted HTTP profile id");
  const httpSecretResult = await saveSecret(page, httpSaved.id, { headers: { Authorization: `Bearer ${httpSecret}` } });
  assert.equal(httpSecretResult.status, 200, "saving an HTTP request-header credential succeeds");
  assert.equal(httpSecretResult.payload.connection.headers, undefined, "the credential-save response does not expose request headers");
  await assertPublicProfileHidesSecret(page, "headers", httpSecret);

  const httpRow = page.locator(`.saved-connection-row[data-connection-id="${httpSaved.id}"]`);
  await httpRow.locator(".saved-connection-edit").click();
  const httpUpdated = { ...http, url: "https://example.com/saved-mcp" };
  await page.locator("#profile-url").fill(httpUpdated.url);
  const httpSaveResponsePromise = page.waitForResponse((response) =>
    response.url() === `${origin}/api/connections` && response.request().method() === "POST");
  await page.locator("#save-profile").click();
  const httpUpdateResponse = await httpSaveResponsePromise;
  assert.equal(httpUpdateResponse.status(), 200, "saving changed HTTP settings through the UI succeeds");
  const httpUpdatePayload = await httpUpdateResponse.json();
  assert.equal(httpUpdatePayload.connection.url, httpUpdated.url);
  assert.equal(httpUpdatePayload.connection.headers, undefined, "the UI save response still omits request headers");

  const httpRowAfterSave = page.locator(`.saved-connection-row[data-connection-id="${httpSaved.id}"]`);
  const httpExportUrl = exportUrl(origin, httpSaved.id, "cursor");
  const httpInitialExportPromise = page.waitForResponse((response) =>
    response.url() === httpExportUrl && response.request().method() === "GET");
  await httpRowAfterSave.getByRole("button", { name: "导出配置" }).click();
  const httpInitialExportResponse = await httpInitialExportPromise;
  assert.equal(httpInitialExportResponse.status(), 200, "Cursor HTTP export succeeds over GET");
  const httpInitialExport = await httpInitialExportResponse.json();
  const httpPanel = httpRowAfterSave.locator(".saved-connection-export-panel");
  const httpCursorExpected = {
    client: "cursor",
    filename: "mcp.json",
    config: {
      mcpServers: {
        [http.name]: {
          url: httpUpdated.url,
          headers: { Authorization: `Bearer ${httpSecret}` },
        },
      },
    },
  };
  assertExport(httpInitialExport, httpCursorExpected);
  assert.deepEqual(JSON.parse(await httpPanel.locator(".saved-connection-export-content").textContent()), httpCursorExpected.config);
  assert.equal(await httpPanel.locator("select[aria-label='选择要导出的 MCP 客户端配置格式'] option[value='claude-desktop']").isDisabled(), true, "Claude Desktop is disabled for HTTP profiles in the UI");
  assert.match(await httpPanel.locator(".saved-connection-export-help").allTextContents().then((texts) => texts.join(" ")), /Claude Desktop 不支持/);

  const unsupportedResponse = await fetch(exportUrl(origin, httpSaved.id, "claude-desktop"));
  assert.equal(unsupportedResponse.status, 400, "the API rejects unsupported Claude Desktop HTTP exports");
  assert.match((await unsupportedResponse.json()).error, /Claude Desktop/);

  const httpVscodeUrl = exportUrl(origin, httpSaved.id, "vscode");
  const httpVscodePromise = waitForExportResponse(page, httpVscodeUrl);
  await httpPanel.locator("select[aria-label='选择要导出的 MCP 客户端配置格式']").selectOption("vscode");
  const httpVscodeExport = await httpVscodePromise;
  const httpVscodeExpected = {
    client: "vscode",
    filename: "mcp-config.json",
    config: httpCursorExpected.config,
  };
  httpVscodeExpected.config.mcpServers[http.name].type = "http";
  assertExport(httpVscodeExport, httpVscodeExpected);
  assert.deepEqual(JSON.parse(await httpPanel.locator(".saved-connection-export-content").textContent()), httpVscodeExpected.config);

  const httpRefreshPromise = waitForExportResponse(page, httpVscodeUrl);
  await httpPanel.getByRole("button", { name: "重新生成" }).click();
  const httpRefreshedExport = await httpRefreshPromise;
  assertExport(httpRefreshedExport, httpVscodeExpected);
  assert.equal(await waitForPanelExport(httpPanel, httpVscodeExpected), httpRefreshedExport.content);
  await assertPublicProfileHidesSecret(page, "headers", httpSecret);

  assert.deepEqual(consoleErrors, [], `browser console errors: ${consoleErrors.join("\n")}`);
  assert.deepEqual(pageErrors, [], `browser page errors: ${pageErrors.join("\n")}`);
  assert.deepEqual(serverErrors, [], `app-origin HTTP 5xx responses: ${serverErrors.join("\n")}`);
  console.log("Client config export smoke passed: UI-saved stdio and HTTP settings, GET previews for all supported clients, secret omission in public APIs, unsupported-client handling, clipboard copy, downloads, refreshes, and browser diagnostics.");
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (isChildRunning()) {
    stopProcessTree("SIGTERM");
    await waitForChildExit(2_000);
  }
  if (isChildRunning()) {
    stopProcessTree("SIGKILL");
    await waitForChildExit(2_000);
  }
  await rm(workDirectory, { recursive: true, force: true });
}

async function saveProfileThroughUi(page, origin, profile) {
  await page.locator("#saved-profile").selectOption("");
  await page.locator("#profile-name").fill(profile.name);
  await page.locator("#profile-transport").selectOption(profile.transport);
  if (profile.transport === "stdio") {
    await page.locator("#profile-command").fill(profile.command);
    await page.locator("#profile-args").fill(profile.args.join("\n"));
    await page.locator("#profile-cwd").fill(profile.cwd);
  } else {
    await page.locator("#profile-url").fill(profile.url);
  }
  const responsePromise = page.waitForResponse((response) =>
    response.url() === `${origin}/api/connections` && response.request().method() === "POST");
  await page.locator("#save-profile").click();
  const response = await responsePromise;
  assert.equal(response.status(), 200, `saving ${profile.transport} through the UI succeeds`);
  return (await response.json()).connection;
}

async function saveSecret(page, connectionId, secretField) {
  return page.evaluate(async ({ id, field }) => {
    const profilesResponse = await fetch("/api/connections");
    if (!profilesResponse.ok) {
      return { status: profilesResponse.status, payload: await profilesResponse.json() };
    }
    const profiles = await profilesResponse.json();
    const profile = profiles.connections.find((connection) => connection.id === id);
    if (!profile) throw new Error(`Saved connection ${id} was not found`);
    const response = await fetch("/api/connections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connection: { ...profile, ...field } }),
    });
    return { status: response.status, payload: await response.json() };
  }, { id: connectionId, field: secretField });
}
