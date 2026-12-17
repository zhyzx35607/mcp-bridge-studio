import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixtureServer = resolve(projectRoot, "examples/tool-recipes/greeting-server.mjs");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= "/root/.cache/ms-playwright";
const { chromium } = await import("playwright");
let baseUrl;
let appOutput = "";
let browser;
let app;
let workDirectory;
const consoleErrors = [];
const pageErrors = [];
const serverErrors = [];

function signalProcessTree(target, signal) {
  if (process.platform === "win32") {
    target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* The process group may already have exited. */ }
  }
}

try {
  const temporaryRoot = process.env.TMPDIR || tmpdir();
  workDirectory = await mkdtemp(join(temporaryRoot, "mcp-call-recipes-smoke-"));
  app = spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts")], {
    cwd: workDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: "0" },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  app.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  app.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  await waitForApp();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 500) serverErrors.push(`${response.status()} ${response.url()}`);
  });
  await page.goto(baseUrl);

  await page.locator("#recipes-tab").click();
  await page.locator(".recipe-empty").waitFor({ state: "visible" });
  assert.equal(await page.locator(".recipe-card").count(), 0, "a fresh library shows its empty state");
  const emptyLibrary = await page.evaluate(async () => {
    const response = await fetch("/api/recipes");
    if (!response.ok) throw new Error(`Recipe library returned HTTP ${response.status}`);
    return response.json();
  });
  assert.deepEqual(emptyLibrary.recipes, [], "the isolated server starts with an empty recipe library");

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
  assert.ok(connectionResponse.ok(), `MCP connection returned HTTP ${connectionResponse.status()}: ${connectionPayload.error || connectionPayload.state?.error || "no server error detail"}`);
  assert.equal(connectionPayload.state?.connected, true, "the fixture MCP server connects successfully");
  await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent?.includes("已连接"), undefined, { timeout: 15_000 }).catch(async (error) => {
    const label = await page.locator("#connection-label").textContent().catch(() => "");
    const hint = await page.locator("#connection-hint").textContent().catch(() => "");
    const pageError = await page.locator("#page-error").textContent().catch(() => "");
    throw new Error(`MCP connection response succeeded but the UI did not settle (status: ${label}; hint: ${hint}; error: ${pageError})\n${appOutput}`, { cause: error });
  });

  await page.locator("button.tool-item").filter({ hasText: "compose_greeting" }).click();
  await page.locator("#field-name").fill("Mira");
  await page.locator("#field-style").selectOption({ label: "warm" });
  const toolCallPromise = page.waitForResponse((response) =>
    response.url().includes("/api/playground/tools/compose_greeting/call") && response.request().method() === "POST");
  await page.locator("#tool-form").evaluate((form) => form.requestSubmit());
  const toolCallResponse = await toolCallPromise;
  assert.ok(toolCallResponse.ok(), `fixture tool call returned HTTP ${toolCallResponse.status()}`);
  await page.locator("#save-as-recipe").waitFor({ state: "visible" });

  await page.locator("#save-as-recipe").click();
  await page.locator("#recipe-create-dialog").waitFor({ state: "visible" });
  await page.locator("#recipe-create-name").fill("Fixture greeting");
  const recipientVariable = page.locator('#recipe-create-variables .recipe-variable-row[data-argument="name"] [data-variable-name]');
  const styleVariable = page.locator('#recipe-create-variables .recipe-variable-row[data-argument="style"] [data-variable-name]');
  await recipientVariable.fill("recipient");
  await styleVariable.fill("greetingStyle");
  const saveResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/recipes") && response.request().method() === "POST");
  await page.locator("#recipe-create-save").click();
  const saveResponse = await saveResponsePromise;
  assert.equal(saveResponse.status(), 201, `recipe save returned HTTP ${saveResponse.status()}`);
  const recipe = (await saveResponse.json()).recipe;
  assert.equal(recipe.name, "Fixture greeting");
  assert.equal(recipe.tool, "compose_greeting");
  assert.deepEqual(recipe.variables.map((variable) => variable.name).sort(), ["greetingStyle", "recipient"]);
  assert.deepEqual(recipe.argumentTemplate, {
    name: { $variable: "recipient" },
    style: { $variable: "greetingStyle" },
  }, "each named variable remains bound to its matching tool argument");

  await page.reload();
  await page.locator("#recipes-tab").click();
  const card = page.locator(`.recipe-card[data-recipe-id="${recipe.id}"]`);
  await card.waitFor({ state: "visible" });
  const recipientInput = card.locator('textarea[data-recipe-input="recipient"]');
  const styleInput = card.locator('textarea[data-recipe-input="greetingStyle"]');
  assert.equal(await recipientInput.inputValue(), '"Mira"', "the recipe reloads with its saved example value");
  assert.equal(await styleInput.inputValue(), '"warm"', "all saved variables reload after a page refresh");

  await recipientInput.fill('"Ada"');
  await styleInput.fill('"formal"');
  const replayRequestPromise = page.waitForRequest((request) =>
    request.url().endsWith(`/api/recipes/${recipe.id}/replay`) && request.method() === "POST");
  const replayResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/recipes/${recipe.id}/replay`) && response.request().method() === "POST");
  await card.locator(".recipe-run").click();
  const replayRequest = await replayRequestPromise;
  assert.deepEqual(replayRequest.postDataJSON().inputs, { recipient: "Ada", greetingStyle: "formal" }, "replay submits the edited variable values");
  const replayResponse = await replayResponsePromise;
  assert.ok(replayResponse.ok(), `recipe replay returned HTTP ${replayResponse.status()}`);
  const replayed = await replayResponse.json();
  assert.deepEqual(replayed.arguments, { name: "Ada", style: "formal" });
  assert.equal(replayed.result.structuredContent.greeting, "Good day, Ada.", "replay returns the fixture's actual MCP result");

  const renderedCard = page.locator(`.recipe-card[data-recipe-id="${recipe.id}"]`);
  await renderedCard.locator("pre.recipe-last-result").getByText("Good day, Ada.").waitFor();
  assert.ok(await renderedCard.locator("time.recipe-executed-at").getAttribute("datetime"), "the UI renders the successful run timestamp");
  const persisted = await page.evaluate(async () => {
    const response = await fetch("/api/recipes");
    if (!response.ok) throw new Error(`Recipe library returned HTTP ${response.status}`);
    return response.json();
  });
  const storedRecipe = persisted.recipes.find((entry) => entry.id === recipe.id);
  assert.ok(storedRecipe, "the recipe remains saved after replay");
  assert.deepEqual(storedRecipe.lastRun.arguments, { name: "Ada", style: "formal" }, "the server persists the edited arguments");
  assert.deepEqual(storedRecipe.lastRun.inputs, { recipient: "Ada", greetingStyle: "formal" }, "the server persists the edited recipe inputs");
  assert.equal(storedRecipe.lastRun.result.structuredContent.greeting, "Good day, Ada.");

  await page.reload();
  await page.locator("#recipes-tab").click();
  const reloadedCard = page.locator(`.recipe-card[data-recipe-id="${recipe.id}"]`);
  await reloadedCard.waitFor({ state: "visible" });
  assert.equal(await reloadedCard.locator('textarea[data-recipe-input="recipient"]').inputValue(), '"Ada"', "the last edited input is restored after a page refresh");
  assert.equal(await reloadedCard.locator('textarea[data-recipe-input="greetingStyle"]').inputValue(), '"formal"', "all last-run inputs are restored after a page refresh");
  assert.equal(await reloadedCard.locator(".recipe-run-status").textContent(), "调用成功", "the successful status remains visible after a page refresh");

  assert.deepEqual(consoleErrors, [], `the browser console has no errors: ${consoleErrors.join("; ")}`);
  assert.deepEqual(pageErrors, [], `the page has no uncaught errors: ${pageErrors.join("; ")}`);
  assert.deepEqual(serverErrors, [], `the browser receives no HTTP 5xx responses: ${serverErrors.join("; ")}`);

  console.log("Call recipes smoke passed: verified the empty library, saved and reloaded a recipe, edited its inputs, and replayed the real MCP tool call.");
} finally {
  await browser?.close().catch(() => {});
  if (app) {
    if (baseUrl && app.exitCode === null && app.signalCode === null) {
      await fetch(`${baseUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
    }
    signalProcessTree(app, "SIGTERM");
    if (app.exitCode === null && app.signalCode === null) {
      await Promise.race([new Promise((resolveExit) => app.once("exit", resolveExit)), delay(2000)]);
    }
    signalProcessTree(app, "SIGKILL");
    if (app.exitCode === null && app.signalCode === null) {
      await Promise.race([new Promise((resolveExit) => app.once("exit", resolveExit)), delay(2000)]);
    }
  }
  if (workDirectory) await rm(workDirectory, { recursive: true, force: true });
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (app.exitCode !== null || app.signalCode !== null) {
      throw new Error(`Node app exited early (${processState(app)}):\n${appOutput}`);
    }
    const port = appOutput.match(/MCP Connection Playground: http:\/\/127\.0\.0\.1:(\d+)/)?.[1];
    if (port) {
      baseUrl = `http://127.0.0.1:${port}`;
      try {
        const response = await fetch(`${baseUrl}/api/playground/state`);
        if (response.ok) return;
      } catch { /* The app is still starting. */ }
    }
    await delay(200);
  }
  throw new Error(`Node app did not become ready after 60 seconds (${processState(app)}):\n${appOutput}`);
}

function processState(target) {
  if (!target) return "not started";
  if (target.signalCode !== null) return `signal ${target.signalCode}`;
  if (target.exitCode !== null) return `exit ${target.exitCode}`;
  return "still running";
}
