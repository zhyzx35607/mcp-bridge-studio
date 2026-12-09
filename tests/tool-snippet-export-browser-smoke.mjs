import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateToolSnippets } from "../src/tool_snippet_export/snippets.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scratchRoot = resolve(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "tool-snippet-export-smoke-"));
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const exampleServer = resolve(projectRoot, "examples/tool-recipes/greeting-server.mjs");
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
const { chromium } = await import("playwright");

const redactionProbe = generateToolSnippets("probe", {
  query: "kept", apiKey: "tool-key-secret", nested: { password: "tool-password-secret" },
}, {
    id: "probe", name: "probe", transport: "stdio", command: "node", args: [
      "--accessToken", "camel-token-secret", "--clientSecret=client-secret-value",
      "--header=Authorization: Bearer header-secret", "--header", "Cookie: session=cookie-secret",
      "--header", "X-Access-Token: custom-header-secret", "-HX-MCP-Secret: custom-mcp-header-secret",
      "-HAuthorization: Bearer attached-header-secret",
      "--endpoint=https://private-host.example/mcp/path-secret?api_key=url-query-secret",
      "--env=API_KEY=environment-secret", "--token", "--password", "following-password-secret",
      "--token", "-p", "following-short-option-secret",
    ],
});
for (const snippet of [redactionProbe.python, redactionProbe.typescript]) {
  for (const secret of ["camel-token-secret", "client-secret-value", "header-secret", "cookie-secret", "custom-header-secret", "custom-mcp-header-secret", "attached-header-secret", "environment-secret", "private-host.example", "path-secret", "url-query-secret", "following-password-secret", "following-short-option-secret", "tool-key-secret", "tool-password-secret"]) {
    assert.doesNotMatch(snippet, new RegExp(secret), `connection and sensitive argument value ${secret} is omitted`);
  }
  assert.match(snippet, /query/);
  assert.match(snippet, /填写连接凭据/);
}
assert.match(redactionProbe.python, /call_tool\("probe"/);
assert.match(redactionProbe.typescript, /name: "probe"/);
const httpProbe = generateToolSnippets("probe", {}, {
  id: "http", name: "http", transport: "http", url: "https://private-host.example/mcp/path-secret?region=west&access_token=http-secret#fragment-secret",
});
for (const snippet of [httpProbe.python, httpProbe.typescript]) {
  for (const secret of ["http-secret", "fragment-secret"]) {
    assert.doesNotMatch(snippet, new RegExp(secret), `HTTP connection secret ${secret} is omitted`);
  }
  assert.match(snippet, /private-host\.example\/mcp\/path-secret/, "the current HTTP server address and path are reused");
  assert.match(snippet, /region=west/, "non-credential HTTP query parameters are reused");
  assert.match(snippet, /access_token=<填写连接凭据>/, "credential query parameters have a visible fill-in placeholder");
}
assert.match(httpProbe.connection, /Streamable HTTP/);
assert.match(httpProbe.connection, /access_token.*填写占位符/);
assert.match(httpProbe.python, /from mcp\.client\.streamable_http import streamablehttp_client/);
const basicAuthProbe = generateToolSnippets("probe", {}, {
  id: "basic", name: "basic", transport: "http", url: "https://alice:top-secret@example.test/mcp",
});
for (const snippet of [basicAuthProbe.python, basicAuthProbe.typescript]) {
  assert.doesNotMatch(snippet, /alice|top-secret/, "HTTP URL userinfo is omitted");
  assert.match(snippet, /MCP_AUTH_USERNAME/);
  assert.match(snippet, /MCP_AUTH_PASSWORD/);
  assert.match(snippet, /Basic/);
}
assert.doesNotMatch(basicAuthProbe.python, /\bhttpx2\b|\bhttp_client\b/);
assert.match(basicAuthProbe.python, /import base64/);
assert.match(basicAuthProbe.python, /streamablehttp_client\(url, headers=headers\)/);
assert.match(basicAuthProbe.connection, /Basic Auth.*MCP_AUTH_USERNAME.*MCP_AUTH_PASSWORD/);

const app = spawn(process.execPath, ["--import", "tsx", resolve(projectRoot, "src/server.ts")], {
  cwd: workDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
app.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
app.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
let browser;

function signalProcessTree(target, signal) {
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* The process group may have exited. */ }
  }
}

try {
  await waitForApp();
  browser = await chromium.launch({ headless: true, channel: "chromium" });
  const context = await browser.newContext();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseUrl });
  const page = await context.newPage();
  await page.goto(baseUrl);

  await page.locator("#profile-name").fill("Greeting snippet example");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill([
    exampleServer,
    "--token=mcp-example-credential",
    "--accessToken", "mcp-example-access-token",
    "--header=Authorization: Bearer mcp-example-header-secret",
    "--header", "Cookie: session=mcp-example-cookie-secret",
    "--header", "X-Access-Token: mcp-example-custom-header-secret",
    "-HX-MCP-Secret: mcp-example-custom-mcp-header-secret",
    "-HAuthorization: Bearer mcp-example-attached-header-secret",
    "--endpoint=https://mcp-private-host.example/mcp/private-path?api_key=mcp-example-url-secret",
    "--env=API_KEY=mcp-example-environment-secret",
    "--token", "--password", "mcp-example-following-password-secret",
    "--token", "-p", "mcp-example-following-short-option-secret",
  ].join("\n"));
  await page.locator("#profile-cwd").fill(projectRoot);
  const connectionResponsePromise = page.waitForResponse((response) => response.url() === `${baseUrl}/api/playground/connect` && response.request().method() === "POST");
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  const connectionResponse = await connectionResponsePromise;
  const connectionPayload = await connectionResponse.json();
  assert.ok(connectionResponse.ok(), `MCP connection returned HTTP ${connectionResponse.status()}: ${connectionPayload.error || "no server error detail"}`);
  assert.equal(connectionPayload.state?.connected, true, "the local stdio MCP server connects successfully");
  await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent?.includes("已连接"), undefined, { timeout: 30_000 });

  await page.locator("button.tool-item").filter({ hasText: "compose_greeting" }).click();
  await page.locator("#field-name").fill("Mira");
  await page.locator("#field-style").selectOption("warm");
  const callResponsePromise = page.waitForResponse((response) => response.url() === `${baseUrl}/api/playground/tools/compose_greeting/call` && response.request().method() === "POST");
  await page.locator("#run-button").click();
  const callResponse = await callResponsePromise;
  const payload = await callResponse.json();
  assert.ok(callResponse.ok(), `MCP tool call returned HTTP ${callResponse.status()}: ${payload.error || "no server error detail"}`);
  assert.equal(payload.result?.structuredContent?.greeting, "Hello, Mira!", "the result came from the real local MCP tool");
  assert.deepEqual(payload.request?.params?.arguments, { name: "Mira", style: "warm" }, "the bridge reports the exact arguments sent to the tool");

  const python = payload.snippets?.python;
  const typescript = payload.snippets?.typescript;
  assert.equal(typeof python, "string", "the successful call response includes a Python snippet");
  assert.equal(typeof typescript, "string", "the successful call response includes a TypeScript snippet");
  for (const [language, snippet] of [["Python", python], ["TypeScript", typescript]]) {
    assert.match(snippet, /compose_greeting/, `${language} snippet names the called tool`);
    assert.match(snippet, /"name": "Mira"/, `${language} snippet preserves the exact name argument`);
    assert.match(snippet, /"style": "warm"/, `${language} snippet preserves the exact style argument`);
    assert.match(snippet, /stdio|标准输入输出/i, `${language} snippet explains the active stdio connection`);
    assert.match(snippet, /greeting-server\.mjs/, `${language} snippet reflects the connected MCP server`);
    for (const secret of ["mcp-example-credential", "mcp-example-access-token", "mcp-example-header-secret", "mcp-example-cookie-secret", "mcp-example-custom-header-secret", "mcp-example-custom-mcp-header-secret", "mcp-example-attached-header-secret", "mcp-example-environment-secret", "mcp-private-host.example", "private-path", "mcp-example-url-secret", "mcp-example-following-password-secret", "mcp-example-following-short-option-secret"]) {
      assert.doesNotMatch(snippet, new RegExp(secret), `${language} snippet omits connection credential ${secret}`);
    }
    assert.match(snippet, /<填写连接凭据>/, `${language} snippet gives a placeholder for redacted connection credentials`);
  }
  assert.match(python, /call_tool\("compose_greeting", arguments=\{"name": "Mira", "style": "warm"\}\)/);
  assert.match(typescript, /callTool\(\{ name: "compose_greeting", arguments: \{\s+"name": "Mira",\s+"style": "warm"\s+\} \}\)/);

  const snippetSection = page.locator("#tool-snippet-export");
  await snippetSection.waitFor({ state: "visible" });
  assert.equal(await page.locator("#snippet-connection-description").textContent(), payload.snippets.connection);
  assert.equal(await page.locator("#tool-snippet-code").textContent(), python, "the result page opens with the generated Python snippet");
  await page.locator("#copy-tool-snippet").click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), python, "the Python copy control copies the generated example");
  await page.locator("#snippet-language-typescript").click();
  assert.equal(await page.locator("#tool-snippet-code").textContent(), typescript, "the result page displays the generated TypeScript snippet");
  await page.locator("#copy-tool-snippet").click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), typescript, "the TypeScript copy control copies the generated example");

  await browser.close();
  console.log("工具示例导出浏览器冒烟通过：连接真实本地 stdio MCP 服务器，调用 compose_greeting，并验证 Python/TypeScript 参数、连接说明与脱敏。");
} finally {
  await browser?.close().catch(() => {});
  if (app.exitCode === null) {
    signalProcessTree(app, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => app.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree(app, "SIGKILL");
  }
  await rm(workDirectory, { recursive: true, force: true });
  await rmdir(scratchRoot).catch(() => {});
}

async function waitForApp() {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    if (app.exitCode !== null) throw new Error(`Node app exited early:\n${appOutput}`);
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
