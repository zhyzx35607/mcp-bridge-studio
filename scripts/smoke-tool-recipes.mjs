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
const workingDirectory = await mkdtemp(resolve(projectRoot, ".tool-recipes-smoke-"));
const outputPath = resolve(workingDirectory, "notes-index.md");
const missingOutputPath = resolve(workingDirectory, "missing", "notes-index.md");
const app = spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts")], {
  cwd: workingDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
let browser;
let context;
let browserErrors = [];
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
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await page.goto(baseUrl);

  await page.locator("#profile-name").fill("本地笔记服务器");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(exampleServer);
  await page.locator("#profile-cwd").fill(projectRoot);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.locator(".connection.connected").waitFor({ timeout: 15_000 });

  const sourceNotes = await readFile(resolve(notesDirectory, "01-start-here.md"), "utf8");
  const firstCall = await callToolFromExplorer(page, "read_notes_directory", { directory: notesDirectory });
  assert.equal(firstCall.result.isError, undefined, "the first real MCP call succeeds");
  assert.equal(firstCall.result.structuredContent.notes.length, 2);
  assert.equal(firstCall.result.structuredContent.notes[0].content, sourceNotes);
  await page.locator("#record-tool-step").click();
  await page.waitForFunction(() => document.querySelectorAll("#recipe-steps .recipe-step-card").length === 1);
  const recordedCard = page.locator("#recipe-results .workflow-output-card").nth(0);
  await recordedCard.waitFor({ state: "visible" });
  assert.match(await recordedCard.locator(".workflow-output-title").textContent(), /第 1 步.*已完成/);
  assert.deepEqual(
    JSON.parse(await recordedCard.locator(".workflow-result-details pre").first().textContent()),
    { directory: notesDirectory },
    "recording a call shows the parameters used for the real MCP call",
  );
  const recordedResult = JSON.parse(await recordedCard.locator(".workflow-output").textContent());
  assert.equal(recordedResult.structuredContent.notes[0].content, sourceNotes, "recording a call shows its real MCP response");

  const secondCall = await callToolFromExplorer(page, "write_markdown_index", {
    outputPath,
    notes: firstCall.result.structuredContent.notes,
  });
  assert.equal(secondCall.result.isError, undefined, "the second real MCP call succeeds");
  assert.equal(secondCall.result.structuredContent.noteCount, 2);
  await page.locator("#record-tool-step").click();
  await page.waitForFunction(() => document.querySelectorAll("#recipe-steps .recipe-step-card").length === 2);

  await page.locator("#recipe-name").fill("生成笔记索引");
  await page.locator("#recipe-description").fill("读取 Markdown 笔记，并将第一步的结果写入索引。");

  const notesSource = page.locator('#recipe-steps select[aria-label="参数 notes 的取值方式"]');
  const notesReference = await notesSource.locator("option").evaluateAll((options) => options
    .map((option) => option.value)
    .find((value) => {
      try {
        const reference = JSON.parse(value);
        return reference.$step && reference.path === "structuredContent.notes";
      } catch { return false; }
    }));
  assert.ok(notesReference, "step 2 offers the notes field returned by step 1");
  await notesSource.selectOption(notesReference);

  const saveResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/tool-recipes") && response.request().method() === "POST");
  await page.locator("#save-recipe").click();
  const saveResponse = await saveResponsePromise;
  assert.ok(saveResponse.ok(), `saving the recipe returned HTTP ${saveResponse.status()}`);
  const savedRecipe = (await saveResponse.json()).recipe;
  assert.equal(savedRecipe.name, "生成笔记索引");
  assert.equal(savedRecipe.steps.length, 2);
  await page.locator("#saved-recipes option").filter({ hasText: savedRecipe.name }).waitFor({ state: "attached" });

  await page.locator("#recipe-name").fill("生成笔记索引（已重命名）");
  await page.locator("#recipe-step-1-outputPath").fill(missingOutputPath);
  const updateResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/tool-recipes/${savedRecipe.id}`) && response.request().method() === "PUT");
  await page.locator("#save-recipe").click();
  const updateResponse = await updateResponsePromise;
  assert.ok(updateResponse.ok(), `renaming and editing recipe arguments returned HTTP ${updateResponse.status()}`);
  const editedRecipe = (await updateResponse.json()).recipe;
  assert.equal(editedRecipe.name, "生成笔记索引（已重命名）", "renaming an existing recipe persists");
  assert.equal(editedRecipe.steps[1].arguments.outputPath, missingOutputPath, "editing a recipe argument persists");
  assert.deepEqual(editedRecipe.steps[1].arguments.notes, JSON.parse(notesReference), "the recorded second step can reference the first step output");
  await page.locator("#saved-recipes option").filter({ hasText: editedRecipe.name }).waitFor({ state: "attached" });

  await page.locator("#new-recipe").click();
  await page.locator("#save-recipe").click();
  await page.locator("#tool-recipe-notice").waitFor({ state: "visible" });
  assert.match(await page.locator("#tool-recipe-notice").textContent(), /至少添加一个工具步骤/);
  assert.equal(await page.locator("#recipe-steps .recipe-step-card").count(), 0, "an empty recipe remains unsaved");

  await page.reload();
  await page.locator("#tool-recipes-tab").click();
  await page.waitForFunction((id) => Array.from(document.querySelectorAll("#saved-recipes option"))
    .some((option) => option.value === id), savedRecipe.id);
  await page.locator("#saved-recipes").selectOption(savedRecipe.id);
  assert.equal(await page.locator("#recipe-name").inputValue(), "生成笔记索引（已重命名）", "the saved recipe opens after a page reload");
  assert.equal(await page.locator(".recipe-step-card").count(), 2, "the saved two-step definition reopens");

  const persisted = await page.evaluate(async () => {
    const response = await fetch("/api/tool-recipes");
    if (!response.ok) throw new Error(`Recipe library returned HTTP ${response.status}`);
    return response.json();
  });
  const storedRecipe = persisted.recipes.find((recipe) => recipe.id === savedRecipe.id);
  assert.ok(storedRecipe, "the server recipe library persists the recipe across reloads");
  assert.deepEqual(storedRecipe.steps[1].arguments.notes, JSON.parse(notesReference), "the stored second step references the first step output");
  assert.equal(storedRecipe.steps[0].arguments.directory, notesDirectory, "the fixed note directory is preserved when reopened");
  assert.equal(storedRecipe.steps[1].arguments.outputPath, missingOutputPath, "the edited index path is preserved when reopened");
  assert.equal(await page.locator('#recipe-steps select[aria-label="参数 notes 的取值方式"]').inputValue(), notesReference, "the reopened editor selects the saved output-field mapping");

  await page.locator("#run-recipe").click();
  const firstStepArguments = await confirmAndReadRecipeStep(page, 0);
  assert.deepEqual(firstStepArguments, { directory: notesDirectory }, "the first step shows the actual arguments sent to MCP");
  const firstRecipeResult = JSON.parse(await page.locator("#recipe-results .workflow-output-card").nth(0).locator(".workflow-output").textContent());
  assert.equal(firstRecipeResult.structuredContent.notes[0].content, sourceNotes, "the first recipe result shows the directory contents");

  const failedArguments = await confirmAndReadRecipeStep(page, 1, true);
  assert.equal(failedArguments.outputPath, missingOutputPath, "the second step shows its edited path");
  const failedCard = page.locator("#recipe-results .workflow-output-card").nth(1);
  const failedResult = JSON.parse(await failedCard.locator(".workflow-output:not(.output-error)").textContent());
  assert.equal(failedResult.isError, true, "an invalid output path exposes the MCP tool error");
  assert.match(JSON.stringify(failedResult), /ENOENT|no such file|不存在/i);
  assert.match(await failedCard.locator(".workflow-output-title").textContent(), /运行失败/);

  await page.locator("#recipe-step-1-outputPath").fill(outputPath);
  const retryPromise = page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/tool-recipes/run-step") || response.request().method() !== "POST") return false;
    try { return response.request().postDataJSON().confirmed === true; } catch { return false; }
  });
  await page.locator(".recipe-run-step").nth(1).click();
  const retryArguments = await confirmAndReadRecipeStep(page, 1, true, retryPromise);
  assert.deepEqual(retryArguments, { outputPath, notes: firstRecipeResult.structuredContent.notes }, "retrying step 2 reuses the successful result from step 1");
  const retriedCard = page.locator("#recipe-results .workflow-output-card").nth(1);
  const retriedResult = JSON.parse(await retriedCard.locator(".workflow-output").textContent());
  assert.equal(retriedResult.isError, undefined, "retrying the failed step succeeds");
  assert.equal(retriedResult.structuredContent.outputPath, outputPath);
  assert.equal(retriedResult.structuredContent.noteCount, 2);

  const index = await readFile(outputPath, "utf8");
  assert.match(index, /# 笔记索引/);
  assert.match(index, /本地笔记工作流/);
  assert.match(index, /实地记录/);
  assert.match(index, /01-start-here\.md/);
  console.log("工具配方 Smoke 通过：真实调用并记录两个 MCP 步骤，验证命名、参数编辑、空配方拦截、失败定位和从失败步骤重跑后生成 Markdown 索引。");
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

async function callToolFromExplorer(page, toolName, arguments_) {
  await page.locator("#explorer-tab").click();
  await page.locator("button.tool-item").filter({ hasText: toolName }).click();
  for (const [name, value] of Object.entries(arguments_)) {
    const control = page.locator(`#field-${name}`);
    await control.fill(typeof value === "string" ? value : JSON.stringify(value));
  }
  const callResponsePromise = page.waitForResponse((response) =>
    response.url().includes(`/api/playground/tools/${encodeURIComponent(toolName)}/call`) && response.request().method() === "POST");
  await page.locator("#tool-form").evaluate((form) => form.requestSubmit());
  const callResponse = await callResponsePromise;
  assert.ok(callResponse.ok(), `real call to ${toolName} returned HTTP ${callResponse.status()}`);
  await page.locator("#record-tool-step").waitFor({ state: "visible" });
  try {
    await page.waitForFunction(() => !document.querySelector("#record-tool-step").disabled, undefined, { timeout: 10_000 });
  } catch (error) {
    const state = await page.evaluate(() => ({
      resultKind: document.querySelector("#result-kind")?.textContent,
      resultText: document.querySelector("#result-content")?.innerText,
      recordDisabled: document.querySelector("#record-tool-step")?.disabled,
      connected: document.querySelector(".connection.connected")?.innerText,
    }));
    throw new Error(`工具调用后未显示可记录结果：${JSON.stringify(state)}；浏览器错误：${browserErrors.join(" | ") || "无"}`, { cause: error });
  }
  return callResponse.json().then((payload) => ({ ...payload, result: payload.result ?? payload }));
}

async function confirmAndReadRecipeStep(page, stepIndex, expectError = false, responsePromise = null) {
  await page.locator("#recipe-confirm-dialog").waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(await page.locator("#recipe-results .workflow-output-card").count(), stepIndex + 1, "the pending step is previewed before its confirmation");
  const pendingCard = page.locator("#recipe-results .workflow-output-card").nth(stepIndex);
  assert.match(await pendingCard.locator(".workflow-result-caption").textContent(), /等待确认/, "the pending step is waiting for confirmation");
  assert.equal(await pendingCard.locator(".workflow-output").count(), 0, "no tool result exists before the user confirms the call");
  const shownArguments = JSON.parse(await page.locator("#recipe-confirm-arguments").textContent());
  const callResponsePromise = responsePromise ?? page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/tool-recipes/run-step") || response.request().method() !== "POST") return false;
    try { return response.request().postDataJSON().confirmed === true; } catch { return false; }
  });
  await page.locator("#recipe-confirm-call").click();
  const callResponse = await callResponsePromise;
  assert.ok(callResponse.ok(), `recipe step ${stepIndex + 1} returned HTTP ${callResponse.status()}`);
  await page.locator("#recipe-results .workflow-output-card").nth(stepIndex).waitFor({ state: "visible" });
  const card = page.locator("#recipe-results .workflow-output-card").nth(stepIndex);
  const actualArguments = JSON.parse(await card.locator(".workflow-result-details pre").first().textContent());
  assert.deepEqual(actualArguments, shownArguments, "the result card shows the exact arguments sent to MCP");
  if (!expectError) {
    const result = JSON.parse(await card.locator(".workflow-output").textContent());
    assert.equal(result.isError, undefined, "the recipe MCP step succeeds");
  }
  return shownArguments;
}

async function waitForApp() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (app.exitCode !== null) throw new Error(`Node 应用提前退出：\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* HTTP listener is starting. */ }
    await delay(200);
  }
  throw new Error(`Node 应用未能启动（PORT=${port}，exitCode=${app.exitCode}）：\n${appOutput}`);
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("无法分配本地端口");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
