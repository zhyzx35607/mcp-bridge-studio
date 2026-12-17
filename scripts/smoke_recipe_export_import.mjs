import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixtureServer = resolve(projectRoot, "examples/tool-recipes/greeting-server.mjs");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= "/root/.cache/ms-playwright";
const { chromium } = await import("playwright");
const appInstances = [];
const consoleErrors = [];
const pageErrors = [];
const serverErrors = [];
let browser;
let context;
let temporaryRoot;

try {
  temporaryRoot = await mkdtemp(join(process.env.TMPDIR || tmpdir(), "mcp-recipe-sharing-smoke-"));
  const sourceApp = await startApp(join(temporaryRoot, "source"));
  const recipientApp = await startApp(join(temporaryRoot, "recipient"));
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ acceptDownloads: true });
  const sourcePage = await context.newPage();
  const recipientPage = await context.newPage();
  for (const page of [sourcePage, recipientPage]) observePage(page);

  await sourcePage.goto(sourceApp.baseUrl);
  await recipientPage.goto(recipientApp.baseUrl);
  await sourcePage.locator("#recipes-tab").click();
  await recipientPage.locator("#recipes-tab").click();
  await sourcePage.locator(".recipe-empty").waitFor({ state: "visible" });
  await recipientPage.locator(".recipe-empty").waitFor({ state: "visible" });
  assert.deepEqual(await listRecipes(sourcePage), [], "the source configuration starts with an empty recipe library");
  assert.deepEqual(await listRecipes(recipientPage), [], "the recipient configuration has its own empty recipe library");

  await connectFixture(sourcePage);
  await sourcePage.locator("button.tool-item").filter({ hasText: "compose_greeting" }).click();
  await sourcePage.locator("#field-name").fill("Mira");
  await sourcePage.locator("#field-style").selectOption({ label: "warm" });
  const sourceCallPromise = sourcePage.waitForResponse((response) =>
    response.url().includes("/api/playground/tools/compose_greeting/call") && response.request().method() === "POST");
  await sourcePage.locator("#tool-form").evaluate((form) => form.requestSubmit());
  const sourceCall = await sourceCallPromise;
  assert.ok(sourceCall.ok(), `source tool call returned HTTP ${sourceCall.status()}`);

  await sourcePage.locator("#save-as-recipe").waitFor({ state: "visible" });
  await sourcePage.locator("#save-as-recipe").click();
  await sourcePage.locator("#recipe-create-dialog").waitFor({ state: "visible" });
  await sourcePage.locator("#recipe-create-name").fill("问候配方");
  await sourcePage.locator('#recipe-create-variables .recipe-variable-row[data-argument="name"] [data-variable-name]').fill("recipient");
  await sourcePage.locator('#recipe-create-variables .recipe-variable-row[data-argument="style"] [data-variable-name]').fill("greetingStyle");
  const saveResponsePromise = sourcePage.waitForResponse((response) =>
    response.url().endsWith("/api/recipes") && response.request().method() === "POST");
  await sourcePage.locator("#recipe-create-save").click();
  const saveResponse = await saveResponsePromise;
  assert.equal(saveResponse.status(), 201, `recipe save returned HTTP ${saveResponse.status()}`);
  const recipe = (await saveResponse.json()).recipe;
  assert.equal(recipe.name, "问候配方");
  assert.equal(recipe.tool, "compose_greeting");

  await sourcePage.locator("#recipes-tab").click();
  const sourceCard = sourcePage.locator(`.recipe-card[data-recipe-id="${recipe.id}"]`);
  await sourceCard.waitFor({ state: "visible" });
  const exportResponsePromise = sourcePage.waitForResponse((response) =>
    response.url().endsWith(`/api/recipes/${recipe.id}/export`) && response.request().method() === "GET");
  const [download] = await Promise.all([
    sourcePage.waitForEvent("download"),
    sourceCard.locator(".recipe-export").click(),
  ]);
  const exportResponse = await exportResponsePromise;
  assert.ok(exportResponse.ok(), `recipe export returned HTTP ${exportResponse.status()}`);
  const apiExport = await exportResponse.json();
  assert.equal(download.suggestedFilename(), "recipe.json", "a non-ASCII recipe name falls back to a valid filename");
  const exportPath = join(temporaryRoot, download.suggestedFilename());
  await download.saveAs(exportPath);
  const exported = JSON.parse(await readFile(exportPath, "utf8"));
  assert.deepEqual(exported, apiExport, "the downloaded file matches the real export API response");
  assert.equal(exported.name, "问候配方");
  assert.equal(exported.tool, "compose_greeting");
  assert.deepEqual(exported.argumentTemplate, {
    name: { $variable: "recipient" },
    style: { $variable: "greetingStyle" },
  });
  assert.equal(Object.hasOwn(exported, "connection"), false, "the portable file omits the source connection");
  assert.equal(Object.hasOwn(exported, "lastRun"), false, "the portable file omits run history");

  const importResponsePromise = recipientPage.waitForResponse((response) =>
    response.url().endsWith("/api/recipes/import") && response.request().method() === "POST");
  const importRequestPromise = recipientPage.waitForRequest((request) =>
    request.url().endsWith("/api/recipes/import") && request.method() === "POST");
  await recipientPage.locator("#recipe-file").setInputFiles(exportPath);
  const [importResponse, importRequest] = await Promise.all([importResponsePromise, importRequestPromise]);
  assert.equal(importResponse.status(), 201, `recipient import returned HTTP ${importResponse.status()}`);
  assert.deepEqual(importRequest.postDataJSON().recipe, exported, "the import UI submits the downloaded recipe JSON");
  const imported = (await importResponse.json()).recipe;
  assert.equal(imported.name, exported.name);
  assert.equal(imported.tool, exported.tool);
  assert.equal(imported.id, exported.id, "a fresh recipient preserves the portable recipe ID");
  assert.equal(Object.hasOwn(imported, "connection"), false, "the recipient does not inherit a source connection");
  assert.deepEqual((await listRecipes(recipientPage)).map((entry) => entry.id), [imported.id]);
  const importedCard = recipientPage.locator(`.recipe-card[data-recipe-id="${imported.id}"]`);
  await importedCard.waitFor({ state: "visible" });

  await connectFixture(recipientPage);
  let releaseRecipeRefresh;
  let resolveRecipeRefreshFetched;
  const recipeRefreshFetched = new Promise((resolveRefresh) => { resolveRecipeRefreshFetched = resolveRefresh; });
  const recipeRefreshHold = new Promise((resolveRefresh) => { releaseRecipeRefresh = resolveRefresh; });
  await recipientPage.route("**/api/recipes", async (route) => {
    const response = await route.fetch();
    resolveRecipeRefreshFetched();
    await recipeRefreshHold;
    await route.fulfill({ response });
  });
  const recipeRefreshResponsePromise = recipientPage.waitForResponse((response) =>
    response.url().endsWith("/api/recipes") && response.request().method() === "GET");
  await recipientPage.locator("#recipes-tab").click();
  try {
    await recipeRefreshFetched;
    await importedCard.locator('textarea[data-recipe-input="recipient"]').fill('"Ada"');
    await importedCard.locator('textarea[data-recipe-input="greetingStyle"]').fill('"formal"');
  } finally {
    releaseRecipeRefresh();
  }
  const recipeRefreshResponse = await recipeRefreshResponsePromise;
  assert.ok(recipeRefreshResponse.ok(), `recipe refresh returned HTTP ${recipeRefreshResponse.status()}`);
  await recipientPage.unroute("**/api/recipes");
  const replayRequestPromise = recipientPage.waitForRequest((request) =>
    request.url().endsWith(`/api/recipes/${imported.id}/replay`) && request.method() === "POST");
  const replayResponsePromise = recipientPage.waitForResponse((response) =>
    response.url().endsWith(`/api/recipes/${imported.id}/replay`) && response.request().method() === "POST");
  await importedCard.locator(".recipe-run").click();
  const replayRequest = await replayRequestPromise;
  assert.deepEqual(replayRequest.postDataJSON().inputs, { recipient: "Ada", greetingStyle: "formal" });
  const replayResponse = await replayResponsePromise;
  assert.ok(replayResponse.ok(), `recipient replay returned HTTP ${replayResponse.status()}`);
  const replayed = await replayResponse.json();
  assert.deepEqual(replayed.arguments, { name: "Ada", style: "formal" });
  assert.equal(replayed.result.structuredContent.greeting, "Good day, Ada.", "the imported recipe replays against the recipient's live MCP connection");
  await importedCard.locator("pre.recipe-last-result").getByText("Good day, Ada.").waitFor();

  assert.deepEqual(consoleErrors, [], `browser consoles have no errors: ${consoleErrors.join("; ")}`);
  assert.deepEqual(pageErrors, [], `browser pages have no uncaught errors: ${pageErrors.join("; ")}`);
  assert.deepEqual(serverErrors, [], `browser requests receive no HTTP 5xx responses: ${serverErrors.join("; ")}`);
  console.log("Recipe export/import smoke passed: exported from one isolated configuration, imported into another, and replayed against its live MCP fixture.");
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  for (const app of appInstances) await stopApp(app);
  if (temporaryRoot) await rm(temporaryRoot, { recursive: true, force: true });
}

async function startApp(workDirectory) {
  await mkdir(workDirectory, { recursive: true });
  const app = {
    workDirectory,
    output: "",
    child: spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts")], {
      cwd: workDirectory,
      env: { ...process.env, HOST: "127.0.0.1", PORT: "0" },
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    }),
  };
  app.child.stdout.setEncoding("utf8").on("data", (chunk) => { app.output += chunk; });
  app.child.stderr.setEncoding("utf8").on("data", (chunk) => { app.output += chunk; });
  appInstances.push(app);
  app.baseUrl = await waitForApp(app);
  return app;
}

async function waitForApp(app) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (app.child.exitCode !== null || app.child.signalCode !== null) {
      throw new Error(`Node app exited early (${processState(app.child)}):\n${app.output}`);
    }
    const port = app.output.match(/MCP Connection Playground: http:\/\/127\.0\.0\.1:(\d+)/)?.[1];
    if (port) {
      const baseUrl = `http://127.0.0.1:${port}`;
      try {
        const response = await fetch(`${baseUrl}/api/playground/state`);
        if (response.ok) return baseUrl;
      } catch {}
    }
    await delay(200);
  }
  throw new Error(`Node app did not become ready after 60 seconds (${processState(app.child)}):\n${app.output}`);
}

async function connectFixture(page) {
  await page.locator("#explorer-tab").click();
  await page.locator("#profile-name").fill("Recipe fixture");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(fixtureServer);
  await page.locator("#profile-cwd").fill(projectRoot);
  const connectionResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/playground/connect") && response.request().method() === "POST");
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  const connectionResponse = await connectionResponsePromise;
  const connectionPayload = await connectionResponse.json();
  assert.ok(connectionResponse.ok(), `fixture MCP connection returned HTTP ${connectionResponse.status()}: ${connectionPayload.error || connectionPayload.state?.error || "no server error detail"}`);
  assert.equal(connectionPayload.state?.connected, true, "the example MCP service connects successfully");
  await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent?.includes("已连接"), undefined, { timeout: 15_000 });
}

async function listRecipes(page) {
  const result = await page.evaluate(async () => {
    const response = await fetch("/api/recipes");
    if (!response.ok) throw new Error(`Recipe API returned HTTP ${response.status}`);
    return response.json();
  });
  return result.recipes;
}

function observePage(page) {
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 500) serverErrors.push(`${response.status()} ${response.url()}`);
  });
}

async function stopApp(app) {
  if (app.baseUrl && app.child.exitCode === null && app.child.signalCode === null) {
    await fetch(`${app.baseUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
  }
  signalProcessTree(app.child, "SIGTERM");
  if (app.child.exitCode === null && app.child.signalCode === null) {
    await Promise.race([new Promise((resolveExit) => app.child.once("exit", resolveExit)), delay(2000)]);
  }
  signalProcessTree(app.child, "SIGKILL");
  if (app.child.exitCode === null && app.child.signalCode === null) {
    await Promise.race([new Promise((resolveExit) => app.child.once("exit", resolveExit)), delay(2000)]);
  }
}

function signalProcessTree(child, signal) {
  if (process.platform === "win32") {
    child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
    } catch {}
  }
}

function processState(child) {
  if (child.signalCode !== null) return `signal ${child.signalCode}`;
  if (child.exitCode !== null) return `exit ${child.exitCode}`;
  return "still running";
}
