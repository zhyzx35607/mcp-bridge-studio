import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

if (process.argv[2] === "--mcp-server") {
  await runMcpServer(process.argv[3]);
} else {
  await runSmoke();
}

async function runSmoke() {
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const scriptPath = fileURLToPath(import.meta.url);
  const appEntry = resolve(projectRoot, "src/server.ts");
  const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
  const workDirectory = await mkdtemp(resolve(process.env.TMPDIR ?? tmpdir(), "compare-mcp-smoke-"));
  const serverChildren = [];
  let app;
  let appUrl;
  let browser;
  let context;
  const browserIssues = [];

  try {
    const { chromium } = await import("playwright");
    const leftServer = await startFixture("left", serverChildren);
    const rightServer = await startFixture("right", serverChildren);

    app = startNode(["--import", tsxLoader, appEntry], workDirectory);
    const appMatch = await waitForOutput(app, /MCP Connection Playground: (http:\/\/127\.0\.0\.1:\d+)/, "MCP Connection Playground");
    appUrl = appMatch[1];
    const stateResponse = await fetch(`${appUrl}/api/playground/state`);
    assert.ok(stateResponse.ok, `the playground state endpoint returned HTTP ${stateResponse.status}`);

    const profiles = [
      { id: "compare-left", name: "Compare left", transport: "http", url: leftServer.url },
      { id: "compare-right", name: "Compare right", transport: "http", url: rightServer.url },
    ];
    for (const profile of profiles) {
      const response = await fetch(`${appUrl}/api/playground/profiles`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ profile }),
      });
      assert.ok(response.ok, `saving ${profile.name} returned HTTP ${response.status}`);
    }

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
    await page.locator("#tool-catalog-tab").click();

    for (const profile of profiles) {
      await page.locator("#tool-catalog-profile").selectOption(profile.id);
      const connectResponsePromise = page.waitForResponse((response) =>
        response.url().endsWith("/api/playground/connect/add") && response.request().method() === "POST");
      await page.locator("#tool-catalog-connect-button").click();
      const connectResponse = await connectResponsePromise;
      assert.ok(connectResponse.ok(), `${profile.name} connection returned HTTP ${connectResponse.status()}: ${await connectResponse.text()}\nFixture output: ${profile.id === "compare-left" ? leftServer.child.output : rightServer.child.output}\nApp output: ${app.output}`);
    }

    await page.waitForFunction(() => document.querySelectorAll(".tool-catalog-item-main").length === 2, undefined, { timeout: 20_000 });
    const leftTool = page.locator(".tool-catalog-item").filter({ hasText: "Compare left" }).locator(".tool-catalog-item-main");
    await leftTool.click();
    const compareSection = page.locator(".tool-catalog-compare");
    await compareSection.waitFor({ state: "visible" });
    const selectors = compareSection.locator(".compare-select");
    await selectors.nth(0).selectOption("compare-left");
    await selectors.nth(1).selectOption("compare-right");
    const query = "parallel smoke argument";
    await page.locator('#tool-catalog-detail [data-field="query"]').fill(query);

    const compareButton = compareSection.getByRole("button", { name: "对比运行" });
    const firstCompareResponsePromise = page.waitForResponse((response) =>
      response.url().includes("/api/playground/tools/compare_probe/compare") && response.request().method() === "POST", { timeout: 10_000 });
    await compareButton.focus();
    await compareButton.press("Enter");
    const firstCompareResponse = await firstCompareResponsePromise;
    assert.ok(firstCompareResponse.ok(), `the first comparison returned HTTP ${firstCompareResponse.status()}`);
    const firstComparison = await firstCompareResponse.json();
    assert.equal(firstComparison.left.ok, true, "the left MCP server succeeds");
    assert.equal(firstComparison.right.ok, true, "the right MCP server succeeds");
    assert.deepEqual(firstComparison.left.result.structuredContent, { server: "left", query });
    assert.deepEqual(firstComparison.right.result.structuredContent, { server: "right", query });

    const firstStates = await Promise.all([getFixtureState(leftServer), getFixtureState(rightServer)]);
    assert.equal(firstStates[0].calls.length, 1, "the left server receives exactly one tool call");
    assert.equal(firstStates[1].calls.length, 1, "the right server receives exactly one tool call");
    assert.deepEqual(firstStates[0].calls[0].arguments, { query }, "the left server receives the submitted arguments");
    assert.deepEqual(firstStates[1].calls[0].arguments, { query }, "the right server receives the same arguments");
    const [leftCall, rightCall] = firstStates.map(({ calls }) => calls[0]);
    assert.ok(leftCall.startedAt < rightCall.finishedAt && rightCall.startedAt < leftCall.finishedAt,
      "the two real MCP calls overlap, confirming parallel execution");

    const resultCards = compareSection.locator(".compare-result");
    await resultCards.nth(0).locator(".result-state").getByText("完成").waitFor();
    await resultCards.nth(1).locator(".result-state").getByText("完成").waitFor();
    assert.match(await resultCards.nth(0).innerText(), /left/);
    assert.match(await resultCards.nth(1).innerText(), /right/);
    await page.waitForFunction(() => document.querySelector(".tool-catalog-compare-status")?.textContent === "对比执行完成：检测到两侧返回结果差异。");

    const rerunQuery = "modified rerun argument";
    await page.locator('#tool-catalog-detail [data-field="query"]').fill(rerunQuery);

    const failResponse = await fetch(`${rightServer.controlUrl}/__smoke/fail-next`, { method: "POST" });
    assert.ok(failResponse.ok, "the right example server accepts the one-shot failure switch");
    const secondCompareResponsePromise = page.waitForResponse((response) =>
      response.url().includes("/api/playground/tools/compare_probe/compare") && response.request().method() === "POST", { timeout: 10_000 });
    await compareButton.focus();
    await compareButton.press("Enter");
    const secondCompareResponse = await secondCompareResponsePromise;
    assert.ok(secondCompareResponse.ok(), `the second comparison returned HTTP ${secondCompareResponse.status()}`);
    const secondComparison = await secondCompareResponse.json();
    assert.equal(secondComparison.left.ok, true, "the left side still succeeds after the right-side failure");
    assert.equal(secondComparison.right.ok, false, "the right-side tool error is reported as a failure");
    assert.match(secondComparison.right.error, /intentional right-side failure/);
    assert.deepEqual(secondComparison.left.result.structuredContent, { server: "left", query: rerunQuery }, "the rerun uses the modified arguments");

    const secondStates = await Promise.all([getFixtureState(leftServer), getFixtureState(rightServer)]);
    assert.equal(secondStates[0].calls.length, 2, "the rerun adds exactly one call to the left server");
    assert.equal(secondStates[1].calls.length, 2, "the rerun adds exactly one call to the right server");
    assert.deepEqual(secondStates[0].calls[1].arguments, { query: rerunQuery });
    assert.deepEqual(secondStates[1].calls[1].arguments, { query: rerunQuery });

    await resultCards.nth(0).locator(".result-state").getByText("完成").waitFor();
    await resultCards.nth(1).locator(".result-state").getByText("失败").waitFor();
    assert.match(await resultCards.nth(0).innerText(), /modified rerun argument/);
    assert.doesNotMatch(await resultCards.nth(0).innerText(), /intentional right-side failure/);
    assert.match(await resultCards.nth(1).locator(".compare-error").textContent(), /intentional right-side failure/);
    await page.waitForFunction(() => document.querySelector(".tool-catalog-compare-status")?.textContent === "对比执行完成：一侧调用失败，另一侧已返回结果。");

    const leftCopy = resultCards.nth(0).locator(".compare-copy");
    const expectedCopiedResult = JSON.parse(await leftCopy.getAttribute("data-copy-value"));
    await leftCopy.click();
    await page.getByRole("button", { name: "已复制" }).waitFor();
    const copiedText = await page.evaluate(() => navigator.clipboard.readText());
    assert.deepEqual(JSON.parse(copiedText), expectedCopiedResult, "copy exports the selected successful side only");
    assert.deepEqual(expectedCopiedResult.structuredContent, { server: "left", query: rerunQuery });
    assert.doesNotMatch(copiedText, /intentional right-side failure|"server": "right"/);
    assert.deepEqual(browserIssues, [], `the browser reported issues: ${browserIssues.join(" | ")}`);

    console.log("MCP server comparison smoke passed: distinct-result status, parallel same-argument execution, changed-argument rerun, one-sided error rendering, and single-side result copying.");
  } finally {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    if (appUrl && app?.exitCode === null && app?.signalCode === null) {
      await fetch(`${appUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
    }
    await stopProcess(app);
    for (const child of serverChildren) await stopProcess(child);
    await rm(workDirectory, { recursive: true, force: true });
  }
}

async function startFixture(side, serverChildren) {
  const child = startNode([fileURLToPath(import.meta.url), "--mcp-server", side], process.cwd());
  serverChildren.push(child);
  const match = await waitForOutput(child, new RegExp(`MCP compare server ${side}: (http:\\/\\/127\\.0\\.0\\.1:\\d+\\/mcp)`), `MCP compare server ${side}`);
  const url = match[1];
  return { child, url, controlUrl: new URL(url).origin };
}

async function runMcpServer(side) {
  assert.ok(side === "left" || side === "right", "MCP server side must be left or right");
  const { Server: McpServer } = await import("@modelcontextprotocol/sdk/server/index.js");
  const { StreamableHTTPServerTransport } = await import("@modelcontextprotocol/sdk/server/streamableHttp.js");
  const { CallToolRequestSchema, ListToolsRequestSchema } = await import("@modelcontextprotocol/sdk/types.js");
  const { setTimeout: sleep } = await import("node:timers/promises");
  const state = { calls: [], failNext: false };
  const host = "127.0.0.1";
  const httpServer = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", `http://${host}`);
    if (url.pathname === "/__smoke/state" && request.method === "GET") {
      response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify(state));
      return;
    }
    if (url.pathname === "/__smoke/fail-next" && request.method === "POST") {
      state.failNext = true;
      response.writeHead(204);
      response.end();
      return;
    }
    if (url.pathname !== "/mcp") {
      response.writeHead(404);
      response.end();
      return;
    }

    const mcpServer = new McpServer({ name: `compare-${side}-example`, version: "1.0.0" }, { capabilities: { tools: {} } });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    mcpServer.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [{
        name: "compare_probe",
        description: "Return this MCP server identity and the supplied argument.",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string", description: "Shared comparison input." } },
          required: ["query"],
          additionalProperties: false,
        },
      }],
    }));
    mcpServer.setRequestHandler(CallToolRequestSchema, async (incoming) => {
      const call = { arguments: incoming.params.arguments ?? {}, startedAt: Date.now() };
      state.calls.push(call);
      const shouldFail = side === "right" && state.failNext;
      if (shouldFail) state.failNext = false;
      await sleep(350);
      call.finishedAt = Date.now();
      if (shouldFail) {
        return { content: [{ type: "text", text: "intentional right-side failure" }], isError: true };
      }
      return {
        content: [{ type: "text", text: `${side}: ${String(call.arguments.query ?? "")}` }],
        structuredContent: { server: side, query: call.arguments.query },
      };
    });

    response.once("close", () => {
      void transport.close();
      void mcpServer.close();
    });
    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(request, response);
    } catch (error) {
      void transport.close();
      void mcpServer.close();
      if (!response.headersSent) {
        response.writeHead(500, { "content-type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      }
    }
  });
  httpServer.listen(0, host, () => {
    const address = httpServer.address();
    if (address && typeof address !== "string") console.log(`MCP compare server ${side}: http://${host}:${address.port}/mcp`);
  });
}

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

async function getFixtureState(server) {
  const response = await fetch(`${server.controlUrl}/__smoke/state`);
  assert.ok(response.ok, `fixture state returned HTTP ${response.status}`);
  return response.json();
}
