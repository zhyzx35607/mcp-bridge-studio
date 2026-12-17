import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appEntry = resolve(projectRoot, "src/server.ts");
const exampleServer = resolve(projectRoot, "examples/live-tool-runner-server.mjs");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= "/root/.cache/ms-playwright";

const temporaryRoot = process.env.TMPDIR || tmpdir();
const workDirectory = await mkdtemp(join(temporaryRoot, "mcp-call-markdown-export-smoke-"));
const credentialSentinel = "MCP_MARKDOWN_EXPORT_CREDENTIAL_SENTINEL_7d48c2";
const serviceName = "MCP Markdown export smoke";
let example;
let app;
let appUrl;
let browser;
let context;
const browserIssues = [];

function startNode(args, cwd) {
  const child = spawn(process.execPath, args, {
    cwd,
    env: { ...process.env, HOST: "127.0.0.1", PORT: "0", TMPDIR: temporaryRoot },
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

async function callToolFromUi(page, toolName) {
  const responsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith(`/api/playground/tools/${encodeURIComponent(toolName)}/call`)
    && response.request().method() === "POST");
  await page.locator("#tool-form").evaluate((form) => form.requestSubmit());
  const response = await responsePromise;
  assert.ok(response.ok(), `${toolName} returned HTTP ${response.status()}`);
  const payload = await response.json();
  await page.locator("#tool-call-markdown-preview").waitFor({ state: "visible" });
  return payload;
}

async function downloadMarkdown(page, fileBaseName) {
  const preview = await page.locator("#tool-call-markdown-content").textContent();
  assert.ok(preview, "the Markdown preview contains the current tool call");
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#download-tool-call-markdown").click();
  const download = await downloadPromise;
  assert.match(download.suggestedFilename(), /\.md$/i, "the browser download is a Markdown file");
  const path = join(workDirectory, `${fileBaseName}.md`);
  await download.saveAs(path);
  const markdown = await readFile(path, "utf8");
  assert.equal(markdown, preview, "the downloaded Markdown matches the rendered preview");
  assert.ok(!markdown.includes(credentialSentinel), "the downloaded Markdown excludes the HTTP URL credential sentinel");
  return markdown;
}

try {
  const { chromium } = await import("playwright");
  example = startNode([exampleServer], projectRoot);
  const endpointMatch = await waitForOutput(
    example,
    /Live tool runner MCP example: (http:\/\/127\.0\.0\.1:\d+\/mcp)/,
    "Live tool runner MCP example",
  );
  const connectionUrl = new URL(endpointMatch[1]);
  connectionUrl.searchParams.set("token", credentialSentinel);

  app = startNode(["--import", tsxLoader, appEntry], workDirectory);
  const appMatch = await waitForOutput(app, /MCP Connection Playground: (http:\/\/127\.0\.0\.1:\d+)/, "MCP Connection Playground");
  appUrl = appMatch[1];

  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") browserIssues.push(`console.error: ${message.text()}`);
  });
  page.on("pageerror", (error) => browserIssues.push(`pageerror: ${error.message}`));
  page.on("response", (response) => {
    if (response.status() >= 500) browserIssues.push(`HTTP ${response.status()}: ${response.url()}`);
  });

  await page.goto(appUrl);
  await page.locator("#profile-name").fill(serviceName);
  await page.locator("#profile-transport").selectOption("http");
  await page.locator("#profile-url").fill(connectionUrl.toString());
  const connectResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/playground/connect") && response.request().method() === "POST");
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  const connectResponse = await connectResponsePromise;
  assert.ok(connectResponse.ok(), `the MCP connection returned HTTP ${connectResponse.status()}`);
  await page.locator(".connection.connected").waitFor({ state: "visible", timeout: 20_000 });
  await page.waitForFunction(() => document.querySelectorAll("button.tool-item").length === 2, undefined, { timeout: 10_000 });
  assert.deepEqual(await page.locator(".tool-item-name").allTextContents(), ["echo", "intentional_error"]);

  await page.locator("button.tool-item").filter({ hasText: "echo" }).click();
  const echoInput = "Markdown export keeps the real echo input.";
  await page.locator("#field-text").fill(echoInput);
  const echoCall = await callToolFromUi(page, "echo");
  assert.deepEqual(echoCall.request.params.arguments, { text: echoInput }, "the UI sends the actual echo input");
  assert.equal(echoCall.result.isError, undefined, "echo returns a successful MCP result");
  assert.deepEqual(echoCall.result.structuredContent, { echoed: echoInput });
  const echoMarkdown = await downloadMarkdown(page, "echo-call");
  assert.match(echoMarkdown, /- 服务："MCP Markdown export smoke"/);
  assert.match(echoMarkdown, /- 工具："echo"/);
  assert.match(echoMarkdown, /## 输入/);
  assert.match(echoMarkdown, /"text": "Markdown export keeps the real echo input\."/);
  assert.match(echoMarkdown, /## 结果/);
  assert.match(echoMarkdown, /"echoed": "Markdown export keeps the real echo input\."/);

  await page.locator("button.tool-item").filter({ hasText: "intentional_error" }).click();
  const errorCall = await callToolFromUi(page, "intentional_error");
  assert.equal(errorCall.result.isError, true, "intentional_error returns an MCP tool error");
  assert.equal(errorCall.result.content[0].text, "这是示例服务器有意返回的工具错误。");
  const errorMarkdown = await downloadMarkdown(page, "intentional-error-call");
  assert.match(errorMarkdown, /- 服务："MCP Markdown export smoke"/);
  assert.match(errorMarkdown, /- 工具："intentional_error"/);
  assert.match(errorMarkdown, /## 输入/);
  assert.match(errorMarkdown, /## 工具错误结果/);
  assert.match(errorMarkdown, /这是示例服务器有意返回的工具错误。/);

  assert.deepEqual(browserIssues, [], `the browser reported issues: ${browserIssues.join(" | ")}`);
  console.log("MCP tool-call Markdown export smoke passed: real echo and intentional_error calls downloaded with inputs/results, excluding the URL credential sentinel.");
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
