import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tsxLoader = import.meta.resolve("tsx");
const exampleServer = resolve(projectRoot, "examples/tool-recipes/server.mjs");
const notesDirectory = resolve(projectRoot, "examples/tool-recipes/notes");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const temporaryRoot = process.env.TMPDIR || tmpdir();
const workingDirectory = await mkdtemp(resolve(temporaryRoot, "mcp-recipe-transfer-smoke-"));
const outputPath = resolve(workingDirectory, "transferred-notes-index.md");
const exportPath = resolve(workingDirectory, "exported-recipe.json");
const profileName = "PRIVATE_TRANSFER_PROFILE_MUST_NOT_BE_EXPORTED";
const credential = "PRIVATE_TRANSFER_CREDENTIAL_MUST_NOT_BE_EXPORTED";
const app = spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts")], {
  cwd: workingDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
let browser;
let context;
const browserErrors = [];
app.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
app.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });

function signalProcessTree(target, signal) {
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch {}
  }
}

try {
  await waitForApp();
  const { chromium } = await import("playwright");
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(`console.error: ${message.text()}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 500) browserErrors.push(`HTTP ${response.status()}: ${response.url()}`);
  });
  await page.goto(baseUrl);

  await page.locator("#profile-name").fill(profileName);
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill([exampleServer, "--token", credential].join("\n"));
  await page.locator("#profile-cwd").fill(projectRoot);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.locator(".connection.connected").waitFor({ timeout: 15_000 });

  const sourceNotes = await readFile(resolve(notesDirectory, "01-start-here.md"), "utf8");
  const firstCall = await callToolFromExplorer(page, "read_notes_directory", { directory: notesDirectory }, browserErrors);
  assert.equal(firstCall.result.isError, undefined, "the first real MCP call succeeds");
  assert.equal(firstCall.result.structuredContent.notes.length, 2);
  assert.equal(firstCall.result.structuredContent.notes[0].content, sourceNotes);
  await page.locator("#record-tool-step").click();
  await page.waitForFunction(() => document.querySelectorAll("#recipe-steps .recipe-step-card").length === 1);

  const secondCall = await callToolFromExplorer(page, "write_markdown_index", {
    outputPath,
    notes: firstCall.result.structuredContent.notes,
  }, browserErrors);
  assert.equal(secondCall.result.isError, undefined, "the second real MCP call succeeds");
  assert.equal(secondCall.result.structuredContent.noteCount, 2);
  await page.locator("#record-tool-step").click();
  await page.waitForFunction(() => document.querySelectorAll("#recipe-steps .recipe-step-card").length === 2);

  await page.locator("#recipe-name").fill("跨工作台生成笔记索引");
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
  const sourceRecipe = (await saveResponse.json()).recipe;
  assert.equal(sourceRecipe.name, "跨工作台生成笔记索引");
  assert.equal(sourceRecipe.steps.length, 2);

  const downloadPromise = page.waitForEvent("download");
  await page.locator("#export-recipe").click();
  const download = await downloadPromise;
  await download.saveAs(exportPath);
  assert.match(await page.locator("#tool-recipe-notice").textContent(), /导出/);
  const exportedRecipe = JSON.parse(await readFile(exportPath, "utf8"));
  assert.equal(exportedRecipe.id, sourceRecipe.id, "the export retains the recipe ID for transfer");
  assert.equal(exportedRecipe.name, sourceRecipe.name);
  assert.equal(exportedRecipe.description, sourceRecipe.description);
  assert.equal(exportedRecipe.steps.length, 2);
  assert.deepEqual(exportedRecipe.steps[1].arguments.notes, JSON.parse(notesReference));
  for (const privateField of ["connection", "profile", "credentials", "results", "executionResults", "lastRun"]) {
    assert.equal(Object.hasOwn(exportedRecipe, privateField), false, `the export omits ${privateField}`);
  }
  assert.equal(JSON.stringify(exportedRecipe).includes(profileName), false, "the export omits the source MCP profile");
  assert.equal(JSON.stringify(exportedRecipe).includes(credential), false, "the export omits source MCP credentials");

  const fileChooserPromise = page.waitForEvent("filechooser");
  await page.locator("#import-tool-recipe").click();
  const fileChooser = await fileChooserPromise;
  const importResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/tool-recipes/import") && response.request().method() === "POST");
  await fileChooser.setFiles(exportPath);
  const importResponse = await importResponsePromise;
  assert.ok(importResponse.ok(), `importing the recipe returned HTTP ${importResponse.status()}`);
  const importedRecipe = (await importResponse.json()).recipe;
  assert.notEqual(importedRecipe.id, exportedRecipe.id, "an import creates a new local recipe ID");
  assert.deepEqual(
    { ...importedRecipe, id: exportedRecipe.id },
    exportedRecipe,
    "import preserves the portable recipe definition while assigning a new ID",
  );
  await page.locator("#tool-recipe-notice").waitFor({ state: "visible" });
  assert.match(await page.locator("#tool-recipe-notice").textContent(), /导入/);
  await page.locator(`#saved-recipes option[value="${importedRecipe.id}"]`).waitFor({ state: "attached" });
  await page.locator("#saved-recipes").selectOption(importedRecipe.id);
  assert.equal(await page.locator("#recipe-name").inputValue(), exportedRecipe.name);
  assert.equal(await page.locator("#recipe-steps .recipe-step-card").count(), 2);
  assert.equal(
    await page.locator('#recipe-steps select[aria-label="参数 notes 的取值方式"]').inputValue(),
    notesReference,
    "the imported editor retains the step-result mapping",
  );

  await page.locator("#run-recipe").click();
  const firstStepArguments = await confirmAndReadRecipeStep(page, 0);
  assert.deepEqual(firstStepArguments, { directory: notesDirectory });
  const firstRecipeResult = JSON.parse(await page.locator("#recipe-results .workflow-output-card").nth(0).locator(".workflow-output").textContent());
  assert.equal(firstRecipeResult.structuredContent.notes[0].content, sourceNotes);

  const secondStepArguments = await confirmAndReadRecipeStep(page, 1);
  assert.equal(secondStepArguments.outputPath, outputPath);
  assert.equal(secondStepArguments.notes.length, 2);
  assert.equal(secondStepArguments.notes[0].content, sourceNotes);
  const secondRecipeResult = JSON.parse(await page.locator("#recipe-results .workflow-output-card").nth(1).locator(".workflow-output").textContent());
  assert.equal(secondRecipeResult.structuredContent.outputPath, outputPath);
  assert.equal(secondRecipeResult.structuredContent.noteCount, 2);

  const index = await readFile(outputPath, "utf8");
  assert.match(index, /# 笔记索引/);
  assert.match(index, /本地笔记工作流/);
  assert.match(index, /实地记录/);
  assert.match(index, /01-start-here\.md/);
  assert.deepEqual(browserErrors, [], `the browser reports no page errors: ${browserErrors.join(" | ")}`);
  console.log("MCP recipe transfer smoke passed: exported a portable two-step JSON recipe, imported it through the UI, and executed both real MCP steps.");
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

async function callToolFromExplorer(page, toolName, arguments_, browserErrors) {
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

async function confirmAndReadRecipeStep(page, stepIndex) {
  await page.locator("#recipe-confirm-dialog").waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(await page.locator("#recipe-results .workflow-output-card").count(), stepIndex + 1);
  const pendingCard = page.locator("#recipe-results .workflow-output-card").nth(stepIndex);
  assert.match(await pendingCard.locator(".workflow-result-caption").textContent(), /等待确认/);
  assert.equal(await pendingCard.locator(".workflow-output").count(), 0);
  const shownArguments = JSON.parse(await page.locator("#recipe-confirm-arguments").textContent());
  const callResponsePromise = page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/tool-recipes/run-step") || response.request().method() !== "POST") return false;
    try { return response.request().postDataJSON().confirmed === true; } catch { return false; }
  });
  await page.locator("#recipe-confirm-call").click();
  const callResponse = await callResponsePromise;
  assert.ok(callResponse.ok(), `recipe step ${stepIndex + 1} returned HTTP ${callResponse.status()}`);
  const card = page.locator("#recipe-results .workflow-output-card").nth(stepIndex);
  await card.waitFor({ state: "visible" });
  const actualArguments = JSON.parse(await card.locator(".workflow-result-details pre").first().textContent());
  assert.deepEqual(actualArguments, shownArguments, "the result card shows the exact arguments sent to MCP");
  const result = JSON.parse(await card.locator(".workflow-output").textContent());
  assert.equal(result.isError, undefined, "the recipe MCP step succeeds");
  return shownArguments;
}

async function waitForApp() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (app.exitCode !== null) throw new Error(`Node application exited early:\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch {}
    await delay(200);
  }
  throw new Error(`Node application failed to start (PORT=${port}, exitCode=${app.exitCode}):\n${appOutput}`);
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("Unable to allocate a local port");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
