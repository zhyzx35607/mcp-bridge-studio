import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { execFileSync, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixtureServer = resolve(projectRoot, "examples/tool-recipes/greeting-server.mjs");
let baseUrl;
const scratchRoot = resolve(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(resolve(scratchRoot, "tool-recipes-smoke-"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
const { chromium } = await import("playwright");
const child = spawn(process.execPath, ["--import", "tsx", resolve(projectRoot, "src/server.ts")], {
  cwd: workDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: "0" },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
child.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
child.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
let browser;

function signalProcessTree(target, signal) {
  if (process.platform === "win32") {
    target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* The process group may already have exited. */ }
  }
}

try {
  await waitForApp();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(baseUrl);
  await page.waitForFunction(() => {
    const label = document.querySelector("#connection-label")?.textContent?.trim();
    return Boolean(label && label !== "Connecting");
  });
  await page.locator("#profile-name").fill("Recipe fixture");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(fixtureServer);
  await page.locator("#profile-cwd").fill(projectRoot);
  const connectionResponsePromise = page.waitForResponse((response) => response.url().endsWith("/api/playground/connect") && response.request().method() === "POST");
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  const connectionResponse = await connectionResponsePromise;
  const connectionPayload = await connectionResponse.json();
  assert.ok(connectionResponse.ok(), `MCP connection returned HTTP ${connectionResponse.status()}: ${connectionPayload.error || connectionPayload.state?.error || "no server error detail"}`);
  assert.equal(connectionPayload.state?.connected, true, "the MCP server accepted the connection and exposed its catalog");
  try {
    await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent?.includes("Connected"), undefined, { timeout: 15_000 });
  } catch (error) {
    const label = await page.locator("#connection-label").textContent().catch(() => "");
    const hint = await page.locator("#connection-hint").textContent().catch(() => "");
    const pageError = await page.locator("#page-error").textContent().catch(() => "");
    throw new Error(`MCP connection response succeeded but the UI did not settle (status: ${label}; hint: ${hint}; error: ${pageError})\n${appOutput}`, { cause: error });
  }

  await page.locator("button.tool-item").filter({ hasText: "compose_greeting" }).click();
  await page.locator("#field-name").fill("Mira");
  await page.locator("#field-style").selectOption({ label: "warm" });
  await page.locator("#save-as-recipe").click();
  await page.locator("#recipe-create-dialog").waitFor({ state: "visible" });
  await page.locator("#recipe-create-name").fill("Fixture greeting");
  const variableNames = page.locator("#recipe-create-variables input[data-variable-name]");
  assert.equal(await variableNames.count(), 2, "the recipe form exposes each tool argument as a named variable");
  const recipientVariable = page.locator('#recipe-create-variables .recipe-variable-row[data-argument="name"] [data-variable-name]');
  const styleVariable = page.locator('#recipe-create-variables .recipe-variable-row[data-argument="style"] [data-variable-name]');
  assert.equal(await recipientVariable.count(), 1);
  assert.equal(await styleVariable.count(), 1);
  await recipientVariable.fill("recipient");
  await styleVariable.fill("greetingStyle");
  const saveResponsePromise = page.waitForResponse((response) => response.url().endsWith("/api/recipes") && response.request().method() === "POST");
  await page.locator("#recipe-create-save").click();
  const saveResponse = await saveResponsePromise;
  assert.ok(saveResponse.ok(), `recipe save returned HTTP ${saveResponse.status()}`);
  const savedPayload = await saveResponse.json();
  const recipe = savedPayload.recipe;
  assert.equal(recipe.name, "Fixture greeting");
  assert.deepEqual(recipe.variables.map((variable) => variable.name).sort(), ["greetingStyle", "recipient"]);
  assert.deepEqual(recipe.argumentTemplate, {
    name: { $variable: "recipient" },
    style: { $variable: "greetingStyle" },
  }, "recipe variables remain bound to their matching tool arguments");

  await page.locator("#recipes-tab").click();
  const card = page.locator(".recipe-card").filter({ hasText: "Fixture greeting" });
  await card.waitFor({ state: "visible" });
  const recipientInput = card.locator('textarea[data-recipe-input="recipient"]');
  const styleInput = card.locator('textarea[data-recipe-input="greetingStyle"]');
  await recipientInput.fill('"Ada"');
  await styleInput.fill('"formal"');
  assert.equal(await recipientInput.inputValue(), '"Ada"');
  assert.equal(await styleInput.inputValue(), '"formal"');
  const replayRequestPromise = page.waitForRequest((request) => request.url().endsWith(`/api/recipes/${recipe.id}/replay`) && request.method() === "POST");
  const replayResponsePromise = page.waitForResponse((response) => response.url().endsWith(`/api/recipes/${recipe.id}/replay`));
  await card.locator(".recipe-run").click();
  const replayRequest = await replayRequestPromise;
  assert.deepEqual(replayRequest.postDataJSON().inputs, { recipient: "Ada", greetingStyle: "formal" }, "replay submits the current values from the recipe inputs");
  const replayResponse = await replayResponsePromise;
  assert.ok(replayResponse.ok(), `recipe replay returned HTTP ${replayResponse.status()}`);
  const replayed = await replayResponse.json();
  assert.equal(replayed.arguments.name, "Ada");
  assert.equal(replayed.arguments.style, "formal");
  assert.equal(replayed.result.structuredContent.greeting, "Good day, Ada.", "replay returns the actual fixture tool result");
  await card.locator("pre.recipe-last-result").getByText("Good day, Ada.").waitFor();
  assert.ok(await card.locator("time.recipe-executed-at").getAttribute("datetime"), "the card renders the execution timestamp");
  assert.ok((await card.locator("pre.recipe-request").textContent()).includes('"method": "tools/call"'), "the card shows copyable JSON-RPC output");
  assert.ok(await card.getByRole("button", { name: /copy/i }).count(), "the request output has a copy control");

  const downloadPromise = page.waitForEvent("download");
  await card.locator(".recipe-export").click();
  const download = await downloadPromise;
  const exportPath = resolve(workDirectory, download.suggestedFilename());
  await download.saveAs(exportPath);
  const exported = JSON.parse(await readFile(exportPath, "utf8"));
  assert.equal(exported.name, "Fixture greeting");
  assert.equal(exported.tool, "compose_greeting");
  assert.equal((await page.locator("#connection-label").textContent())?.trim(), "Connected", "export leaves the current MCP connection selected");

  const cliExportPath = resolve(workDirectory, "cli-export.json");
  execFileSync("npm", ["run", "--silent", "recipes", "--", "export", recipe.id, cliExportPath, "--url", baseUrl], { cwd: projectRoot, encoding: "utf8" });
  assert.equal(JSON.parse(await readFile(cliExportPath, "utf8")).tool, "compose_greeting", "the CLI exports portable recipe JSON");
  const cliImportOutput = execFileSync("npm", ["run", "--silent", "recipes", "--", "import", cliExportPath, "--url", baseUrl], { cwd: projectRoot, encoding: "utf8" });
  assert.equal(JSON.parse(cliImportOutput).recipe.name, "Fixture greeting", "the CLI imports portable recipe JSON");

  const cliOutput = execFileSync("npm", ["run", "--silent", "recipes", "--", "replay", recipe.id, "--url", baseUrl, "--input", "recipient=Rae", "--input", 'greetingStyle="formal"'], { cwd: projectRoot, encoding: "utf8" });
  const cliReplay = JSON.parse(cliOutput);
  assert.equal(cliReplay.result.structuredContent.greeting, "Good day, Rae.", "the CLI replays the saved recipe with edited variables");

  const importResponsePromise = page.waitForResponse((response) => response.url().endsWith("/api/recipes/import") && response.request().method() === "POST");
  await page.locator("#recipe-file").setInputFiles(exportPath);
  const importResponse = await importResponsePromise;
  assert.ok(importResponse.ok(), `recipe import returned HTTP ${importResponse.status()}`);
  await page.waitForFunction(() => document.querySelectorAll(".recipe-card").length >= 3);
  const stateResponse = await fetch(`${baseUrl}/api/playground/state`);
  const state = await stateResponse.json();
  assert.equal(state.connected, true, "import keeps the existing MCP connection active");
  assert.equal(state.profile?.name, "Recipe fixture", "import preserves the selected connection profile");

  await context.close();
  console.log("Tool recipes smoke passed: saved a fixture tool call in the UI, replayed edited variables through the UI and CLI, verified the real MCP result and timestamp, exported JSON, and retained the selected connection on import.");
} finally {
  await browser?.close().catch(() => {});
  if (child.exitCode === null && child.signalCode === null) {
    signalProcessTree(child, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2000)]);
    if (child.exitCode === null && child.signalCode === null) signalProcessTree(child, "SIGKILL");
  }
  await rm(workDirectory, { recursive: true, force: true });
  await rmdir(scratchRoot).catch(() => {});
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Node app exited early (${processState(child)}):\n${appOutput}`);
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
  throw new Error(`Node app did not become ready after 60 seconds (${processState(child)}):\n${appOutput}`);
}

function processState(target) {
  if (target.signalCode !== null) return `signal ${target.signalCode}`;
  if (target.exitCode !== null) return `exit ${target.exitCode}`;
  return "still running";
}
