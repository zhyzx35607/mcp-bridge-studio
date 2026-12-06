import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/tool-recipes/server.mjs");
const notesDirectory = resolve(projectRoot, "examples/tool-recipes/notes");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const workingDirectory = await mkdtemp(resolve(projectRoot, ".tool-recipes-smoke-"));
const outputPath = resolve(workingDirectory, "notes-index.md");
const app = spawn(process.execPath, ["--import", "tsx", resolve(projectRoot, "src/server.ts")], {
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
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.locator(".connection.connected").waitFor({ timeout: 15_000 });
  await page.locator("button.tool-item").filter({ hasText: "read_notes_directory" }).click();
  await page.locator("#add-tool-to-recipe").click();
  await page.waitForFunction(() => document.querySelectorAll("#recipe-steps .recipe-step-card").length === 1);
  await page.waitForFunction(() => Array.from(document.querySelectorAll("#recipe-tool-picker option"))
    .some((option) => option.value === "read_notes_directory"));

  await page.locator("#recipe-name").fill("生成笔记索引");
  await page.locator("#recipe-description").fill("读取 Markdown 笔记，并将第一步的结果写入索引。");
  await addStep(page, "write_markdown_index");
  await page.locator("#recipe-step-0-directory").fill(notesDirectory);
  await page.locator("#recipe-step-1-outputPath").fill(outputPath);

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

  await page.reload();
  await page.locator("#tool-recipes-tab").click();
  await page.waitForFunction((id) => Array.from(document.querySelectorAll("#saved-recipes option"))
    .some((option) => option.value === id), savedRecipe.id);
  await page.locator("#saved-recipes").selectOption(savedRecipe.id);
  assert.equal(await page.locator("#recipe-name").inputValue(), "生成笔记索引", "the saved recipe opens after a page reload");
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
  assert.equal(storedRecipe.steps[1].arguments.outputPath, outputPath, "the fixed index path is preserved when reopened");
  assert.equal(await page.locator('#recipe-steps select[aria-label="参数 notes 的取值方式"]').inputValue(), notesReference, "the reopened editor selects the saved output-field mapping");

  const sourceNotes = await readFile(resolve(notesDirectory, "01-start-here.md"), "utf8");
  let actualNotes;
  await page.locator("#run-recipe").click();
  for (let stepIndex = 0; stepIndex < 2; stepIndex += 1) {
    await page.locator("#recipe-confirm-dialog").waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(await page.locator("#recipe-results .workflow-output-card").count(), stepIndex, "no tool call runs before its confirmation");
    const shownArguments = JSON.parse(await page.locator("#recipe-confirm-arguments").textContent());
    if (stepIndex === 0) assert.deepEqual(shownArguments, { directory: notesDirectory });
    else assert.deepEqual(shownArguments, { outputPath, notes: actualNotes });

    const callResponsePromise = page.waitForResponse((response) => {
      if (!response.url().endsWith("/api/tool-recipes/run-step") || response.request().method() !== "POST") return false;
      try { return response.request().postDataJSON().confirmed === true; } catch { return false; }
    });
    await page.locator("#recipe-confirm-call").click();
    const callResponse = await callResponsePromise;
    assert.ok(callResponse.ok(), `MCP step ${stepIndex + 1} returned HTTP ${callResponse.status()}`);
    await page.waitForFunction((count) => document.querySelectorAll("#recipe-results .workflow-output-card").length === count, stepIndex + 1);

    const card = page.locator("#recipe-results .workflow-output-card").nth(stepIndex);
    const actualArguments = JSON.parse(await card.locator(".workflow-result-details pre").first().textContent());
    assert.deepEqual(actualArguments, shownArguments, "the result card shows the exact arguments sent to MCP");
    const result = JSON.parse(await card.locator(".workflow-output").textContent());
    assert.equal(result.isError, undefined, "the MCP tool call succeeds");
    if (stepIndex === 0) {
      actualNotes = result.structuredContent.notes;
      assert.equal(actualNotes.length, 2);
      assert.equal(result.structuredContent.notes[0].content, sourceNotes);
    } else {
      assert.equal(result.structuredContent.outputPath, outputPath);
      assert.equal(result.structuredContent.noteCount, 2);
      assert.match(result.structuredContent.markdown, /# 笔记索引/);
    }
  }

  const index = await readFile(outputPath, "utf8");
  assert.match(index, /# 笔记索引/);
  assert.match(index, /本地笔记工作流/);
  assert.match(index, /实地记录/);
  assert.match(index, /01-start-here\.md/);
  console.log("工具配方 Smoke 通过：浏览器创建并重开两步配方，确认真实 MCP 调用参数，第一步字段映射到第二步并生成磁盘 Markdown 索引。");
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

async function addStep(page, toolName) {
  await page.locator("#recipe-tool-picker").selectOption(toolName);
  await page.locator("#recipe-add-step").click();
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
  throw new Error(`Node 应用未能启动：\n${appOutput}`);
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
