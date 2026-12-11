import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tsxLoader = import.meta.resolve("tsx");
const exampleServer = resolve(projectRoot, "examples/tool-recipes/server.mjs");
const notesDirectory = resolve(projectRoot, "examples/tool-recipes/notes");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const workingDirectory = await mkdtemp(resolve(projectRoot, ".tool-chains-smoke-"));
const outputPath = resolve(workingDirectory, "notes-index.md");
const failedOutputPath = resolve(workingDirectory, "missing", "notes-index.md");
const app = spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts")], {
  cwd: workingDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
let browser;
let context;
app.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
app.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });

function signalProcessTree(target, signal) {
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* The process group may have exited. */ }
  }
}

try {
  await waitForApp();
  const { chromium } = await import("playwright");
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(baseUrl);

  await page.locator("#profile-name").fill("本地笔记服务器");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(exampleServer);
  await page.locator("#profile-cwd").fill(projectRoot);
  const connectResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/playground/connect") && response.request().method() === "POST");
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  const connectResponse = await connectResponsePromise;
  const connectPayload = await connectResponse.json().catch(() => ({}));
  assert.ok(connectResponse.ok(), `connecting the local MCP server returned HTTP ${connectResponse.status()}${connectPayload.error ? `: ${connectPayload.error}` : ""}`);
  await page.locator(".connection.connected").waitFor({ timeout: 15_000 });

  await page.locator('#tool-list').getByRole('button', { name: '加入工具流程 write_markdown_index' }).waitFor({ state: 'visible' });
  await page.locator('#tool-list').getByRole('button', { name: '加入工具流程 write_markdown_index' }).click();
  await page.locator('#tool-chains-view').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelectorAll('.tool-chain-step').length === 1,
    undefined, { timeout: 15_000 });

  await page.locator('#explorer-tab').click();
  await page.locator('#tool-list').getByRole('button', { name: '加入工具流程 read_notes_directory' }).waitFor({ state: 'visible' });
  await page.locator('#tool-list').getByRole('button', { name: '加入工具流程 read_notes_directory' }).click();
  await page.locator('#tool-chains-view').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelectorAll('.tool-chain-step').length === 2,
    undefined, { timeout: 15_000 });

  const stepRows = page.locator('.tool-chain-step');
  assert.deepEqual(await stepRows.locator('[data-step-tool]').evaluateAll((selects) => selects.map((select) => select.value)),
    ['write_markdown_index', 'read_notes_directory'], 'tools added from the real catalog keep their chosen order');
  await page.getByRole('button', { name: '上移第 2 步' }).click();
  assert.deepEqual(await stepRows.locator('[data-step-tool]').evaluateAll((selects) => selects.map((select) => select.value)),
    ['read_notes_directory', 'write_markdown_index'], 'the step controls move the reader before the index writer');

  await page.waitForFunction((name) => Array.from(document.querySelectorAll("#tool-chains-server option"))
    .some((option) => option.textContent.trim() === name), "本地笔记服务器", { timeout: 15_000 });
  const serverSelect = page.locator("#tool-chains-server");
  const serverId = await serverSelect.locator("option").evaluateAll((options) => options
    .find((option) => option.textContent.includes("本地笔记服务器"))?.value);
  assert.ok(serverId, "the connected local MCP server is available to tool chains");
  await serverSelect.selectOption(serverId);

  await stepRows.first().locator("[data-step-tool]").selectOption("read_notes_directory");
  await stepRows.first().locator("[data-step-arguments]").fill(JSON.stringify({ directory: notesDirectory }, null, 2));
  assert.deepEqual(JSON.parse(await stepRows.first().locator("[data-step-arguments]").inputValue()), { directory: notesDirectory });
  await page.locator("#tool-chains-name").fill("读取并生成笔记索引");
  const secondStep = stepRows.nth(1);
  await secondStep.locator("[data-step-tool]").selectOption("write_markdown_index");
  await secondStep.locator("[data-step-arguments]").fill(JSON.stringify({ outputPath }, null, 2));
  await secondStep.click();
  await page.locator("#tool-chains-reference-target").fill("notes");
  const firstStepId = await stepRows.first().getAttribute("data-step-id");
  assert.ok(firstStepId, "the first step exposes its stable reference id");
  await page.locator("#tool-chains-reference-step").selectOption(firstStepId);
  await page.locator("#tool-chains-reference-path").fill("structuredContent.notes");
  await page.locator("#tool-chains-insert-reference").click();

  const saveResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/tool-workflows") && response.request().method() === "POST");
  await page.locator("#tool-chains-save").click();
  const saveResponse = await saveResponsePromise;
  assert.ok(saveResponse.ok(), `saving the chain returned HTTP ${saveResponse.status()}`);
  const savedChain = (await saveResponse.json()).chain;
  assert.equal(savedChain.name, "读取并生成笔记索引");
  assert.equal(savedChain.steps.length, 2);
  assert.deepEqual(savedChain.steps[0].arguments, { directory: notesDirectory });

  await page.reload();
  await page.locator("#tool-chains-tab").click();
  const savedSelector = page.locator("#tool-chains-saved");
  await page.waitForFunction((id) => Array.from(document.querySelectorAll("#tool-chains-saved option"))
    .some((option) => option.value === id), savedChain.id);
  await savedSelector.selectOption(savedChain.id);
  await page.waitForFunction((name) => document.querySelector("#tool-chains-name").value === name,
    "读取并生成笔记索引", { timeout: 15_000 });
  await page.waitForFunction(() => {
    const runButton = document.querySelector("#tool-chains-run");
    const firstTool = document.querySelector(".tool-chain-step [data-step-tool]");
    return runButton && !runButton.disabled && firstTool
      && Array.from(firstTool.options).some((option) => option.value === "read_notes_directory"
        && option.textContent.trim() === "read_notes_directory");
  }, undefined, { timeout: 15_000 });
  assert.equal(await page.locator("#tool-chains-name").inputValue(), "读取并生成笔记索引", "the saved chain reopens after reload");
  assert.equal(await stepRows.count(), 2, "the saved two-step definition reopens");

  await page.locator("#tool-chains-name").fill("笔记目录索引流程");
  const renameResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-workflows/${savedChain.id}`) && response.request().method() === "PATCH");
  await page.locator("#tool-chains-rename").click();
  const renameResponse = await renameResponsePromise;
  assert.ok(renameResponse.ok(), `renaming the chain returned HTTP ${renameResponse.status()}`);
  await page.waitForFunction((id) => Array.from(document.querySelectorAll("#tool-chains-saved option"))
    .some((option) => option.value === id && option.textContent.includes("笔记目录索引流程")), savedChain.id);

  const sourceNotes = await readFile(resolve(notesDirectory, "01-start-here.md"), "utf8");
  const firstRunResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-workflows/${savedChain.id}/run`) && response.request().method() === "POST");
  await page.locator("#tool-chains-run").click();
  const firstRunResponse = await firstRunResponsePromise;
  assert.ok(firstRunResponse.ok(), `running the chain returned HTTP ${firstRunResponse.status()}`);
  const firstRunChain = (await firstRunResponse.json()).chain;
  const firstRun = firstRunChain.lastRun;
  assert.equal(firstRun.status, "success", JSON.stringify(firstRun, null, 2));
  assert.deepEqual(firstRun.steps.map((step) => step.status), ["success", "success"]);
  assert.deepEqual(firstRun.steps[0].arguments, { directory: notesDirectory });
  assert.equal(firstRun.steps[0].result.structuredContent.notes.length, 2);
  assert.equal(firstRun.steps[0].result.structuredContent.notes[0].content, sourceNotes);
  assert.deepEqual(firstRun.steps[1].arguments, {
    outputPath,
    notes: firstRun.steps[0].result.structuredContent.notes,
  }, "the second MCP call receives the first step's real structured result");
  assert.equal(firstRun.steps[1].result.structuredContent.outputPath, outputPath);
  assert.equal(firstRun.steps[1].result.structuredContent.noteCount, 2);
  assert.match(firstRun.steps[1].result.structuredContent.markdown, /# 笔记索引/);
  await page.locator("#tool-chains-results").getByText("write_markdown_index", { exact: false }).waitFor();
  const index = await readFile(outputPath, "utf8");
  assert.match(index, /# 笔记索引/);
  assert.match(index, /本地笔记工作流/);
  assert.match(index, /实地记录/);
  assert.match(index, /01-start-here\.md/);

  await secondStep.locator("[data-step-arguments]").fill(JSON.stringify({
    outputPath: failedOutputPath,
    notes: { $step: firstStepId, path: "structuredContent.notes" },
  }, null, 2));
  const updateResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-workflows/${savedChain.id}`) && response.request().method() === "PUT");
  await page.locator("#tool-chains-save").click();
  const updateResponse = await updateResponsePromise;
  assert.ok(updateResponse.ok(), `updating the chain returned HTTP ${updateResponse.status()}`);
  const failedRunResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-workflows/${savedChain.id}/run`) && response.request().method() === "POST");
  await page.locator("#tool-chains-run").click();
  const failedRunResponse = await failedRunResponsePromise;
  assert.ok(failedRunResponse.ok(), `a failed tool step is returned as a run result, HTTP ${failedRunResponse.status()}`);
  const failedRun = (await failedRunResponse.json()).chain.lastRun;
  assert.equal(failedRun.status, "failed");
  assert.deepEqual(failedRun.steps.map((step) => step.status), ["success", "failed"]);
  assert.match(failedRun.steps[1].error, /ENOENT|no such file/i);
  await page.locator("#tool-chains-results").getByText(/失败|failed/i).waitFor();

  const retryOutputPath = resolve(workingDirectory, "notes-index-retry.md");
  await secondStep.locator("[data-step-arguments]").fill(JSON.stringify({
    outputPath: retryOutputPath,
    notes: { $step: firstStepId, path: "structuredContent.notes" },
  }, null, 2));
  const retryUpdateResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-workflows/${savedChain.id}`) && response.request().method() === "PUT");
  await page.locator("#tool-chains-save").click();
  const retryUpdateResponse = await retryUpdateResponsePromise;
  assert.ok(retryUpdateResponse.ok(), `saving the corrected failed-step input returned HTTP ${retryUpdateResponse.status()}`);
  const retryButton = page.locator("#tool-chains-results .tool-chain-result").nth(1)
    .locator(`button[data-retry-step="${failedRun.steps[1].stepId}"]`);
  await retryButton.waitFor({ state: "visible" });
  const retryRequestPromise = page.waitForRequest((request) =>
    request.url().endsWith(`/api/tool-workflows/${savedChain.id}/run`) && request.method() === "POST");
  const retryResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-workflows/${savedChain.id}/run`) && response.request().method() === "POST");
  await retryButton.click();
  const retryRequest = await retryRequestPromise;
  assert.deepEqual(retryRequest.postDataJSON(), { fromStepId: failedRun.steps[1].stepId },
    "retry requests only the failed step, reusing prior successful results");
  const retryResponse = await retryResponsePromise;
  assert.ok(retryResponse.ok(), `retrying the failed step returned HTTP ${retryResponse.status()}`);
  const retriedRun = (await retryResponse.json()).chain.lastRun;
  assert.equal(retriedRun.status, "success", JSON.stringify(retriedRun, null, 2));
  assert.deepEqual(retriedRun.steps.map((step) => step.status), ["success", "success"]);
  assert.deepEqual(retriedRun.steps[0].result, failedRun.steps[0].result,
    "retry preserves the first step result instead of calling it again");
  assert.deepEqual(retriedRun.steps[1].arguments, {
    outputPath: retryOutputPath,
    notes: failedRun.steps[0].result.structuredContent.notes,
  });
  const retriedIndex = await readFile(retryOutputPath, "utf8");
  assert.match(retriedIndex, /# 笔记索引/);
  assert.match(retriedIndex, /实地记录/);

  const failedDirectory = resolve(workingDirectory, "missing-notes");
  await stepRows.first().locator("[data-step-arguments]").fill(JSON.stringify({ directory: failedDirectory }, null, 2));
  const firstFailureUpdatePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-workflows/${savedChain.id}`) && response.request().method() === "PUT");
  await page.locator("#tool-chains-save").click();
  const firstFailureUpdate = await firstFailureUpdatePromise;
  assert.ok(firstFailureUpdate.ok(), `saving the first-step failure case returned HTTP ${firstFailureUpdate.status()}`);
  const firstFailureRunPromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-workflows/${savedChain.id}/run`) && response.request().method() === "POST");
  await page.locator("#tool-chains-run").click();
  const firstFailureResponse = await firstFailureRunPromise;
  assert.ok(firstFailureResponse.ok(), `the first-step failure is returned as a run result, HTTP ${firstFailureResponse.status()}`);
  const firstFailure = (await firstFailureResponse.json()).chain.lastRun;
  assert.equal(firstFailure.status, "failed");
  assert.deepEqual(firstFailure.steps.map((step) => step.status), ["failed", "skipped"]);
  assert.match(firstFailure.steps[0].error, /ENOENT|no such file/i);

  await stepRows.first().locator("[data-step-arguments]").fill(JSON.stringify({ directory: notesDirectory }, null, 2));
  const firstRetryUpdatePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-workflows/${savedChain.id}`) && response.request().method() === "PUT");
  await page.locator("#tool-chains-save").click();
  const firstRetryUpdate = await firstRetryUpdatePromise;
  assert.ok(firstRetryUpdate.ok(), `saving the corrected first-step input returned HTTP ${firstRetryUpdate.status()}`);
  const firstRetryButton = page.locator("#tool-chains-results .tool-chain-result").first()
    .locator(`button[data-retry-step="${firstFailure.steps[0].stepId}"]`);
  await firstRetryButton.waitFor({ state: "visible" });
  const firstRetryRequestPromise = page.waitForRequest((request) =>
    request.url().endsWith(`/api/tool-workflows/${savedChain.id}/run`) && request.method() === "POST");
  const firstRetryResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-workflows/${savedChain.id}/run`) && response.request().method() === "POST");
  await firstRetryButton.click();
  const firstRetryRequest = await firstRetryRequestPromise;
  assert.deepEqual(firstRetryRequest.postDataJSON(), { fromStepId: firstFailure.steps[0].stepId },
    "retrying the first step starts again from that failed step");
  const firstRetryResponse = await firstRetryResponsePromise;
  assert.ok(firstRetryResponse.ok(), `retrying the failed first step returned HTTP ${firstRetryResponse.status()}`);
  const firstRetriedRun = (await firstRetryResponse.json()).chain.lastRun;
  assert.equal(firstRetriedRun.status, "success", JSON.stringify(firstRetriedRun, null, 2));
  assert.deepEqual(firstRetriedRun.steps.map((step) => step.status), ["success", "success"]);
  assert.deepEqual(firstRetriedRun.steps[0].arguments, { directory: notesDirectory });
  assert.deepEqual(firstRetriedRun.steps[1].arguments, {
    outputPath: retryOutputPath,
    notes: firstRetriedRun.steps[0].result.structuredContent.notes,
  }, "the second step still receives the newly retried first-step result");

  const historyResponse = await page.evaluate(async () => {
    const response = await fetch("/api/tool-call-history");
    if (!response.ok) throw new Error(`Tool call history returned HTTP ${response.status}`);
    return response.json();
  });
  const chainCalls = historyResponse.calls.filter((call) =>
    ["read_notes_directory", "write_markdown_index"].includes(call.toolName));
  assert.equal(chainCalls.length, 8, "successful runs, both failure cases, and both retries are recorded in tool-call history");
  assert.ok(chainCalls.some((call) => call.toolName === "write_markdown_index" && call.error), "the failing MCP call is recorded with its error");

  console.log("工具流程浏览器冒烟通过：真实目录添加与排序、MCP 两步实跑、结果引用、保存重开、重命名、首步与后续步骤重试及调用历史均已验证。");
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (app.exitCode === null) {
    await fetch(`${baseUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
    signalProcessTree(app, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => app.once("exit", resolveExit)), delay(2000)]);
    signalProcessTree(app, "SIGKILL");
    if (app.exitCode === null) await Promise.race([new Promise((resolveExit) => app.once("exit", resolveExit)), delay(2000)]);
  }
  await rm(workingDirectory, { recursive: true, force: true });
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (app.exitCode !== null) throw new Error(`Node 应用提前退出：\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* HTTP listener is starting. */ }
    await delay(200);
  }
  throw new Error(`Node 应用未能启动：\n${appOutput}`);
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  assert.ok(address && typeof address === "object");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
