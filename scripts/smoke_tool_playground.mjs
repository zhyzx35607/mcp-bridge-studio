import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appEntry = resolve(projectRoot, "src/server.ts");
const exampleServer = resolve(projectRoot, "examples/live-tool-runner-server.mjs");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
const workDirectory = await mkdtemp(resolve(process.env.TMPDIR ?? tmpdir(), "tool-playground-smoke-"));

let app;
let example;
let appUrl;
let browser;
let context;
const browserIssues = [];

function startNode(args, cwd) {
  const child = spawn(process.execPath, args, {
    cwd,
    env: { ...process.env, HOST: "127.0.0.1", PORT: "0" },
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
    try { process.kill(-child.pid, signal); } catch { }
  }
}

async function stopProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  signalProcessTree(child, "SIGTERM");
  await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2500)]);
  if (child.exitCode === null && child.signalCode === null) {
    signalProcessTree(child, "SIGKILL");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(1500)]);
  }
}

async function waitForOutput(child, pattern, description) {
  for (let attempt = 0; attempt < 225; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`${description} exited before becoming ready:\n${child.output}`);
    }
    const match = child.output.match(pattern);
    if (match) return match;
    await delay(200);
  }
  throw new Error(`${description} did not become ready:\n${child.output}`);
}

try {
  const { chromium } = await import("playwright");
  example = startNode([exampleServer], projectRoot);
  const endpointMatch = await waitForOutput(
    example,
    /Live tool runner MCP example: (http:\/\/127\.0\.0\.1:\d+\/mcp)/,
    "Live tool runner MCP example",
  );

  app = startNode(["--import", tsxLoader, appEntry], workDirectory);
  const appMatch = await waitForOutput(app, /MCP Connection Playground: (http:\/\/127\.0\.0.1:\d+)/, "MCP Connection Playground");
  appUrl = appMatch[1];
  const stateResponse = await fetch(`${appUrl}/api/playground/state`);
  assert.ok(stateResponse.ok, `the playground state endpoint returned HTTP ${stateResponse.status}`);

  browser = await chromium.launch({ headless: true });
  context = await browser.newContext();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: appUrl });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") browserIssues.push(`console.error: ${message.text()}`);
  });
  page.on("pageerror", (error) => browserIssues.push(`pageerror: ${error.message}`));
  page.on("response", (response) => {
    if (response.status() >= 500) browserIssues.push(`HTTP ${response.status()}: ${response.url()}`);
  });
  await page.goto(appUrl);
  await page.locator("#profile-name").fill("Live tool runner example");
  await page.locator("#profile-transport").selectOption("http");
  await page.locator("#profile-url").fill(endpointMatch[1]);
  const connectResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/playground/connect") && response.request().method() === "POST");
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  const connectResponse = await connectResponsePromise;
  assert.ok(connectResponse.ok(), `the MCP connection returned HTTP ${connectResponse.status()}`);
  await page.locator(".connection.connected").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.locator("#transport-kind").textContent(), "STREAMABLE HTTP");
  await page.waitForFunction(() => document.querySelectorAll("button.tool-item").length === 2, undefined, { timeout: 10_000 });
  assert.deepEqual(await page.locator(".tool-item-name").allTextContents(), ["echo", "intentional_error"]);
  const sessionsResponse = await fetch(`${appUrl}/api/playground/sessions`);
  assert.deepEqual((await sessionsResponse.json()).sessions[0].toolsCount, 2, "session summaries count tools across pages");
  const catalogResponse = await fetch(`${appUrl}/api/tool-catalog`);
  assert.deepEqual((await catalogResponse.json()).tools.map(({ name }) => name), ["echo", "intentional_error"]);
  const toolsResponse = await fetch(`${appUrl}/api/tools`);
  assert.deepEqual((await toolsResponse.json()).tools.map(({ name }) => name), ["echo", "intentional_error"]);

  const echoText = "Hello from the tool playground smoke test.";
  const echoCall = await callToolFromExplorer(page, "echo", { text: echoText });
  assert.equal(echoCall.result.isError, undefined, "echo returns a successful MCP tool result");
  assert.deepEqual(echoCall.result.structuredContent, { echoed: echoText });
  const renderedEcho = JSON.parse(await page.locator("#result-content .output-json").textContent());
  assert.deepEqual(renderedEcho, { echoed: echoText }, "the browser renders the successful structured result");

  const snippetSection = page.locator("#tool-snippet-export");
  await snippetSection.waitFor({ state: "visible" });
  assert.match(await page.locator("#snippet-connection-description").textContent(), /Streamable HTTP/i);
  const pythonSnippet = await page.locator("#tool-snippet-code").textContent();
  assert.match(pythonSnippet, /echo/);
  assert.match(pythonSnippet, new RegExp(escapeRegExp(echoText)));
  await page.locator("#copy-tool-snippet").click();
  await page.getByRole("button", { name: /已复制/ }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), pythonSnippet, "copy preserves the complete Python example");

  await page.locator("#snippet-language-typescript").click();
  const typescriptSnippet = await page.locator("#tool-snippet-code").textContent();
  assert.match(typescriptSnippet, /echo/);
  assert.match(typescriptSnippet, new RegExp(escapeRegExp(echoText)));
  await page.locator("#copy-tool-snippet").click();
  await page.getByRole("button", { name: /已复制/ }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), typescriptSnippet, "copy preserves the complete TypeScript example");

  const errorCall = await callToolFromExplorer(page, "intentional_error", {});
  assert.equal(errorCall.result.isError, true, "intentional_error returns an MCP tool error result");
  assert.equal(errorCall.result.content[0].text, "这是示例服务器有意返回的工具错误。");
  assert.match(await page.locator("#result-content .output-error").textContent(), /这是示例服务器有意返回的工具错误。/);
  assert.deepEqual(browserIssues, [], `the browser reported issues: ${browserIssues.join(" | ")}`);

  console.log("工具工作台冒烟检查通过：已验证 Streamable HTTP 连接、真实工具调用、结果展示和 Python/TypeScript 示例复制。");
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (appUrl && app?.exitCode === null && app?.signalCode === null) {
    await fetch(`${appUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
  }
  await stopProcess(app);
  await stopProcess(example);
  await rm(workDirectory, { recursive: true, force: true });
}

async function callToolFromExplorer(page, toolName, arguments_) {
  await page.locator("#explorer-tab").click();
  await page.locator("button.tool-item").filter({ hasText: toolName }).click();
  for (const [name, value] of Object.entries(arguments_)) {
    await page.locator(`#field-${name}`).fill(typeof value === "string" ? value : JSON.stringify(value));
  }
  const callResponsePromise = page.waitForResponse((response) =>
    response.url().includes(`/api/playground/tools/${encodeURIComponent(toolName)}/call`) && response.request().method() === "POST");
  await page.locator("#tool-form").evaluate((form) => form.requestSubmit());
  const callResponse = await callResponsePromise;
  assert.ok(callResponse.ok(), `the real ${toolName} call returned HTTP ${callResponse.status()}`);
  const payload = await callResponse.json();
  await page.locator("#record-tool-step").waitFor({ state: "visible" });
  await page.waitForFunction(() => !document.querySelector("#record-tool-step").disabled, undefined, { timeout: 10_000 });
  return { ...payload, result: payload.result ?? payload };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
