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
const workDirectory = await mkdtemp(resolve(process.env.TMPDIR ?? tmpdir(), "tool-playground-recovery-smoke-"));

let app;
let example;
let appUrl;
let browser;
let context;
const browserIssues = [];
const toolCallRequests = [];
const catalogCallRequests = [];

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

async function submitTool(page, toolName) {
  const responsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith(`/api/playground/tools/${encodeURIComponent(toolName)}/call`)
    && response.request().method() === "POST");
  await page.locator("#tool-form").evaluate((form) => form.requestSubmit());
  const response = await responsePromise;
  assert.ok(response.ok(), `the ${toolName} tool call returned HTTP ${response.status()}`);
  const payload = await response.json();
  await page.locator("#record-tool-step").waitFor({ state: "visible" });
  await page.waitForFunction(() => !document.querySelector("#record-tool-step").disabled, undefined, { timeout: 10_000 });
  return payload;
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
  const appMatch = await waitForOutput(app, /MCP Connection Playground: (http:\/\/127\.0\.0\.1:\d+)/, "MCP Connection Playground");
  appUrl = appMatch[1];

  browser = await chromium.launch({ headless: true });
  context = await browser.newContext();
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") browserIssues.push(`console.error: ${message.text()}`);
  });
  page.on("pageerror", (error) => browserIssues.push(`pageerror: ${error.message}`));
  page.on("response", (response) => {
    if (response.status() >= 500) browserIssues.push(`HTTP ${response.status()}: ${response.url()}`);
  });
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() === "POST" && pathname.startsWith("/api/playground/tools/") && pathname.endsWith("/call")) {
      toolCallRequests.push(request);
    }
    if (request.method() === "POST" && pathname.startsWith("/api/tool-catalog/") && pathname.endsWith("/call")) {
      catalogCallRequests.push(request);
    }
  });

  await page.goto(appUrl);
  await page.locator("#profile-name").fill("Live tool runner recovery smoke");
  await page.locator("#profile-transport").selectOption("http");
  await page.locator("#profile-url").fill(endpointMatch[1]);
  const connectResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/playground/connect") && response.request().method() === "POST");
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  const connectResponse = await connectResponsePromise;
  assert.ok(connectResponse.ok(), `the MCP connection returned HTTP ${connectResponse.status()}`);
  const connection = await connectResponse.json();
  const serverId = connection.state?.profileId;
  assert.ok(serverId, "the connected MCP server has a profile id for catalog calls");

  await page.locator(".connection.connected").waitFor({ state: "visible", timeout: 20_000 });
  await page.waitForFunction(() => document.querySelectorAll("button.tool-item").length === 2, undefined, { timeout: 10_000 });
  assert.deepEqual(await page.locator(".tool-item-name").allTextContents(), ["echo", "intentional_error"], "the browser lists both MCP tools");

  await page.locator("button.tool-item").filter({ hasText: "echo" }).click();
  const echoText = "Keep these inputs available for another run.";
  const echoField = page.locator("#field-text");
  await echoField.fill("   ");
  await page.locator("#tool-form").evaluate((form) => form.requestSubmit());
  await page.locator(".field-error").waitFor({ state: "visible" });
  assert.equal(await page.locator(".field-error").textContent(), "此项为必填项。", "required arguments show a clear Chinese validation message");
  assert.equal(await echoField.inputValue(), "   ", "invalid input remains available for correction");
  assert.equal(toolCallRequests.length, 0, "invalid arguments are rejected before sending a tool call");

  await echoField.fill(echoText);

  const firstEcho = await submitTool(page, "echo");
  assert.deepEqual(firstEcho.request.params.arguments, { text: echoText }, "the first call sends the entered value");
  assert.equal(firstEcho.result.isError, undefined, "echo returns a successful MCP tool result");
  assert.deepEqual(firstEcho.result.structuredContent, { echoed: echoText });
  assert.equal(await echoField.inputValue(), echoText, "the tool form preserves values after a successful call");

  const replayedEcho = await submitTool(page, "echo");
  assert.deepEqual(replayedEcho.request.params.arguments, { text: echoText }, "rerunning submits the preserved value");
  assert.deepEqual(replayedEcho.result.structuredContent, { echoed: echoText }, "the replay succeeds with the preserved value");
  assert.equal(await echoField.inputValue(), echoText, "the tool form preserves values after rerunning");

  await page.locator("button.tool-item").filter({ hasText: "intentional_error" }).click();
  const intentionalError = await submitTool(page, "intentional_error");
  assert.equal(intentionalError.result.isError, true, "intentional_error returns an MCP service error");
  assert.equal(intentionalError.result.content[0].text, "这是示例服务器有意返回的工具错误。");
  assert.match(await page.locator("#result-content .output-error").textContent(), /这是示例服务器有意返回的工具错误。/);
  assert.match(await page.locator("#result-state").textContent(), /工具错误/, "the MCP error is rendered as a tool result");
  await page.locator(".connection.connected").waitFor({ state: "visible" });

  await page.locator("button.tool-item").filter({ hasText: "echo" }).click();
  await page.locator("#field-text").fill("The connection still works after a tool error.");
  const recoveredEcho = await submitTool(page, "echo");
  assert.equal(recoveredEcho.result.isError, undefined, "a later tool call succeeds after an MCP service error");
  assert.deepEqual(recoveredEcho.result.structuredContent, { echoed: "The connection still works after a tool error." });
  await page.locator(".connection.connected").waitFor({ state: "visible" });

  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator(".tool-catalog-item").filter({ hasText: "intentional_error" }).locator(".tool-catalog-item-main").click();
  await page.locator("#tool-catalog-detail h3").getByText("intentional_error", { exact: true }).waitFor();
  const catalogErrorResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/tool-catalog/${encodeURIComponent(serverId)}/intentional_error/call`
    && response.request().method() === "POST");
  await page.locator(".tool-catalog-run-actions button[type=submit]").click();
  const catalogErrorResponse = await catalogErrorResponsePromise;
  assert.ok(catalogErrorResponse.ok(), `the catalog intentional_error call returned HTTP ${catalogErrorResponse.status()}`);
  const catalogError = await catalogErrorResponse.json();
  assert.equal(catalogError.result.isError, true, "the catalog receives the MCP service error result");
  assert.equal(catalogError.result.content[0].text, "这是示例服务器有意返回的工具错误。");
  const catalogResult = page.locator(".tool-catalog-run-result");
  await catalogResult.locator("[data-call-content][data-call-error]").waitFor();
  await catalogResult.locator("[data-call-content] .output-text").getByText("这是示例服务器有意返回的工具错误。", { exact: true }).waitFor();
  assert.equal(await catalogResult.evaluate((result) => result.classList.contains("is-error")), true, "the catalog marks the MCP result as an error");

  await page.locator(".tool-catalog-item").filter({ hasText: "echo" }).locator(".tool-catalog-item-main").click();
  await page.locator("#tool-catalog-detail h3").getByText("echo", { exact: true }).waitFor();
  const catalogEchoText = "The tool catalog recovers after an MCP tool error.";
  await page.locator('#tool-catalog-detail [data-field="text"]').fill(catalogEchoText);
  const catalogEchoResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/tool-catalog/${encodeURIComponent(serverId)}/echo/call`
    && response.request().method() === "POST");
  await page.locator(".tool-catalog-run-actions button[type=submit]").click();
  const catalogEchoResponse = await catalogEchoResponsePromise;
  assert.ok(catalogEchoResponse.ok(), `the catalog echo call returned HTTP ${catalogEchoResponse.status()}`);
  const catalogEcho = await catalogEchoResponse.json();
  assert.equal(catalogEcho.result.isError, undefined, "the catalog echo succeeds after the MCP service error");
  assert.deepEqual(catalogEcho.result.structuredContent, { echoed: catalogEchoText });
  await page.locator(".tool-catalog-run-result [data-call-content] .output-text").getByText(catalogEchoText, { exact: true }).waitFor();
  assert.equal(await catalogResult.evaluate((result) => result.classList.contains("is-error")), false, "the successful catalog result replaces the error state");
  assert.deepEqual(catalogCallRequests.map((request) => new URL(request.url()).pathname), [
    `/api/tool-catalog/${encodeURIComponent(serverId)}/intentional_error/call`,
    `/api/tool-catalog/${encodeURIComponent(serverId)}/echo/call`,
  ], "both calls go through the tool catalog endpoint");
  assert.deepEqual(browserIssues, [], `the browser reported issues: ${browserIssues.join(" | ")}`);

  console.log("Tool playground recovery smoke passed: tools listed, echo replayed with preserved input, MCP service errors rendered, and both Explorer and tool catalog recovered successfully.");
} catch (error) {
  console.error("Tool playground recovery smoke failed:");
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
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
