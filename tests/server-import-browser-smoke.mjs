import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
const playgroundServer = resolve(projectRoot, "examples/connection-playground-server.mjs");
const recipesServer = resolve(projectRoot, "examples/tool-recipes/server.mjs");
const temporaryDirectory = await mkdtemp(join(tmpdir(), "server-import-browser-smoke-"));
const configPath = join(temporaryDirectory, "mcp-config.json");
const serverName = "网页导入的本地示例";
const greetInput = "Ada";
const expectedGreeting = `Hello, ${greetInput}.`;
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const config = {
  mcpServers: {
    [serverName]: {
      command: process.execPath,
      args: [playgroundServer],
      cwd: projectRoot,
      env: { SERVER_IMPORT_BROWSER_SMOKE: "previewed-value" },
    },
    "网页导入的配方示例": {
      command: process.execPath,
      args: [recipesServer],
      cwd: projectRoot,
    },
  },
};
await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
const configText = JSON.stringify(config, null, 2);
const child = spawn(process.execPath, ["--import", fileURLToPath(import.meta.resolve("tsx")), resolve(projectRoot, "src/server.ts")], {
  cwd: temporaryDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
child.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
child.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
let browser;
const browserErrors = [];
const failedResponses = [];

try {
  await waitForApp();
  const { chromium } = await import("playwright");
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(`console.error: ${message.text()}`);
  });
  page.on("pageerror", (error) => browserErrors.push(`pageerror: ${error.message}`));
  page.on("response", (response) => {
    if (response.url().startsWith(baseUrl) && response.status() >= 500) {
      failedResponses.push(`${response.status()} ${response.url()}`);
    }
  });

  await page.goto(baseUrl);
  await page.locator("#server-import-json").fill(configText);
  await page.locator("#server-import-preview").click();
  await page.waitForFunction(
    () => document.querySelector("#server-import-status")?.textContent?.includes("已预览 2 个服务器"),
    undefined,
    { timeout: 30_000 },
  );
  assert.equal(await page.locator(".server-import-item").count(), 2, "the pasted client config previews both servers");
  const preview = page.locator(".server-import-item").filter({ hasText: serverName });
  assert.match(await preview.textContent(), new RegExp(serverName));
  assert.match(await preview.textContent(), new RegExp(playgroundServer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  await preview.locator("details summary").click();
  assert.match(await preview.locator("details pre").textContent(), /previewed-value/);
  assert.match(await preview.locator("details pre").textContent(), /SERVER_IMPORT_BROWSER_SMOKE/);

  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#server-import-submit").click();
  await page.waitForFunction(
    () => document.querySelector("#server-import-status")?.textContent?.includes("导入完成：2 个服务器已连接"),
    undefined,
    { timeout: 60_000 },
  );
  const results = page.locator(".server-import-result");
  assert.equal(await results.count(), 2, "both imported servers appear in the results");
  assert.match(await results.filter({ hasText: serverName }).textContent(), /greet/);
  assert.match(await results.filter({ hasText: "网页导入的配方示例" }).textContent(), /read_notes_directory/);
  const discoveredServers = await results.evaluateAll((cards) => cards.map((card) => {
    const server = card.querySelector(".server-import-result-details strong")?.textContent?.trim() ?? "";
    const toolText = card.querySelector(".server-import-result-tools")?.textContent?.trim() ?? "";
    const tools = toolText.startsWith("工具：") ? toolText.slice("工具：".length).split("、").filter(Boolean) : [];
    return { server, tools };
  }));
  assert.deepEqual(
    discoveredServers.find((item) => item.server === serverName)?.tools,
    ["greet"],
    "the real local MCP server discovery lists greet",
  );
  assert.deepEqual(
    discoveredServers.find((item) => item.server === "网页导入的配方示例")?.tools,
    ["read_notes_directory", "write_markdown_index"],
    "the second real local MCP server discovery lists its available tools",
  );

  await page.locator("#server-import-catalog").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator("#tool-catalog-search").fill("greet");
  const greetTool = page.locator(".tool-catalog-item").filter({ hasText: serverName });
  const discoveredToolName = (await greetTool.locator(".tool-catalog-item-main > strong").textContent())?.trim();
  assert.equal(discoveredToolName, "greet", "the discovered tool appears in the catalog");
  await greetTool.locator(".tool-catalog-item-main").click();
  const greetArguments = { name: greetInput };
  await page.locator('#tool-catalog-detail [data-field="name"]').fill(greetArguments.name);
  const callResponsePromise = page.waitForResponse((response) =>
    response.url().includes("/api/tool-catalog/") && response.url().endsWith("/greet/call"));
  await page.locator(".tool-catalog-run-actions button[type=submit]").click();
  const callResponse = await callResponsePromise;
  assert.ok(callResponse.ok(), `the imported tool call returned HTTP ${callResponse.status()}`);
  const call = await callResponse.json();
  const expectedStructuredResult = { greeting: expectedGreeting, recipient: greetInput, tone: "friendly" };
  assert.deepEqual(call.result.structuredContent, expectedStructuredResult, "the UI executes the discovered tool with deterministic input and output");
  await page.locator(".tool-catalog-run-result").getByText(expectedGreeting, { exact: true }).waitFor();

  assert.deepEqual(browserErrors, [], "the import and call flow has no browser console or page errors");
  assert.deepEqual(failedResponses, [], "the import and call flow has no HTTP 5xx responses");
  console.log("Server import browser E2E smoke passed with live MCP discovery and invocation:");
  console.log(JSON.stringify({
    entry: "npm run smoke:local-tool",
    transport: "stdio (local MCP example servers)",
    discoveredServers,
    invocation: {
      server: serverName,
      tool: discoveredToolName,
      arguments: greetArguments,
      httpStatus: callResponse.status(),
      structuredResult: call.result.structuredContent,
    },
    browserErrors: browserErrors.length,
    http5xxResponses: failedResponses.length,
  }, null, 2));
} finally {
  await browser?.close().catch(() => {});
  if (child.exitCode === null) {
    await fetch(`${baseUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
    signalProcessTree("SIGTERM");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree("SIGKILL");
  }
  await rm(temporaryDirectory, { recursive: true, force: true });
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`App exited early (${child.exitCode ?? child.signalCode}):\n${appOutput}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/connections`);
      if (response.ok) return;
    } catch {}
    await delay(200);
  }
  throw new Error(`App did not become ready after 60 seconds:\n${appOutput}`);
}

function signalProcessTree(signal) {
  if (process.platform === "win32") {
    child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (child.pid !== undefined) {
    try { process.kill(-child.pid, signal); } catch {}
  }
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
