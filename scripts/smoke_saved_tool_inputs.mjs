import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appEntry = resolve(projectRoot, "src/server.ts");
const exampleServer = resolve(projectRoot, "examples/tool-forms-server.mjs");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
const serverName = "Saved tool inputs smoke";
const presetName = "Saved echo arguments";
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const workDirectory = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "mcp-saved-tool-inputs-smoke-"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= "/root/.cache/ms-playwright";

let app;
let browser;
let serverId;
let appOutput = "";

try {
  const { chromium } = await import("playwright");
  app = spawn(process.execPath, ["--import", tsxLoader, appEntry], {
    cwd: workDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  app.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  app.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  await waitForApp();

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const serverErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 500) serverErrors.push(`${response.status()} ${response.url()}`);
  });
  await page.goto(baseUrl);
  await page.locator("#profile-name").fill(serverName);
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(exampleServer);
  await page.locator("#profile-cwd").fill(projectRoot);

  const connectResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/playground/connect") && response.request().method() === "POST");
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  const connectResponse = await connectResponsePromise;
  assert.ok(connectResponse.ok(), `the local MCP server connection returned HTTP ${connectResponse.status()}`);
  const connection = await connectResponse.json();
  serverId = connection.state?.profileId;
  assert.ok(serverId, "the connected local MCP server has a session id");
  await page.waitForFunction(
    () => document.querySelector("#connection-label")?.textContent?.includes("已连接"),
    undefined,
    { timeout: 60_000 },
  );

  await openEchoTool(page);
  const form = page.locator(".tool-catalog-input-form");
  await fillArguments(form);
  const expectedArguments = {
    text: "Saved tool inputs work",
    count: 7,
    enabled: true,
    mode: "完整",
    labels: ["smoke"],
    nested: { region: "local", weight: 1.25 },
  };

  await saveWithPrompt(page, form.locator("[data-save-tool-preset]"), presetName);
  await form.locator("[data-tool-preset-select] option").filter({ hasText: presetName }).waitFor({ state: "attached" });

  await page.reload();
  await openEchoTool(page);
  const reopenedForm = page.locator(".tool-catalog-input-form");
  const presetSelect = reopenedForm.locator("[data-tool-preset-select]");
  await presetSelect.locator("option").filter({ hasText: presetName }).waitFor({ state: "attached" });
  await presetSelect.selectOption({ label: presetName });
  await reopenedForm.locator("[data-apply-tool-preset]").click();
  await page.waitForFunction(
    () => document.querySelector('.tool-catalog-input-form [data-field="text"]')?.value === "Saved tool inputs work",
  );
  assert.deepEqual(await readArguments(reopenedForm), expectedArguments, "the saved set restores all tool input fields");

  const renamedPresetName = `${presetName} renamed`;
  const renameDialogPromise = page.waitForEvent("dialog");
  const renameClickPromise = reopenedForm.locator("[data-rename-tool-preset]").click();
  const renameDialog = await renameDialogPromise;
  assert.equal(renameDialog.type(), "prompt", "renaming a saved set asks for its new name");
  await renameDialog.accept(renamedPresetName);
  await renameClickPromise;
  await presetSelect.locator("option").filter({ hasText: renamedPresetName }).waitFor({ state: "attached" });
  assert.equal(
    await presetSelect.locator("option").evaluateAll((options, originalName) =>
      options.filter((option) => option.textContent?.trim() === originalName).length,
    presetName),
    0,
    "the original name is replaced",
  );

  const callUrl = `${baseUrl}/api/tool-catalog/${encodeURIComponent(serverId)}/echo_schema/call`;
  const callResponsePromise = page.waitForResponse((response) => response.url() === callUrl);
  await reopenedForm.locator("button[type=submit]").click();
  const callResponse = await callResponsePromise;
  assert.ok(callResponse.ok(), `the saved arguments return HTTP ${callResponse.status()}`);
  const call = await callResponse.json();
  assert.deepEqual(JSON.parse(callResponse.request().postData()).arguments, expectedArguments);
  assert.deepEqual(call.result.structuredContent.received, expectedArguments, "the real MCP server receives the saved arguments");
  await page.locator(".tool-catalog-run-result [data-call-content]").getByText("已收到表单参数。", { exact: true }).waitFor();

  const deleteConfirmationPromise = page.waitForEvent("dialog");
  const deleteClickPromise = reopenedForm.locator("[data-delete-tool-preset]").click();
  const deleteConfirmation = await deleteConfirmationPromise;
  assert.equal(deleteConfirmation.type(), "confirm", "deleting a saved set asks for confirmation");
  await deleteConfirmation.accept();
  await deleteClickPromise;
  await presetSelect.locator("option").filter({ hasText: presetName }).waitFor({ state: "detached" });

  await page.reload();
  await openEchoTool(page);
  const reloadedPreset = page.locator(".tool-catalog-input-form [data-tool-preset-select] option").filter({ hasText: renamedPresetName });
  assert.equal(await reloadedPreset.count(), 0, "the deleted set stays gone after reloading the tool");

  assert.deepEqual(consoleErrors, [], "the browser console has no errors");
  assert.deepEqual(pageErrors, [], "the page has no uncaught errors");
  assert.deepEqual(serverErrors, [], "the browser receives no HTTP 5xx responses");
  console.log("Saved tool inputs browser smoke passed: connected a real stdio MCP server, saved, restored, renamed, and submitted arguments through the UI, then verified deletion.");
} finally {
  await browser?.close().catch(() => {});
  if (app) {
    const disconnectPath = serverId
      ? `/api/playground/disconnect/${encodeURIComponent(serverId)}`
      : "/api/playground/disconnect";
    await fetch(`${baseUrl}${disconnectPath}`, { method: "POST" }).catch(() => {});
    await stopProcess(app);
  }
  await rm(workDirectory, { recursive: true, force: true });
}

async function openEchoTool(page) {
  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator("#tool-catalog-search").fill("echo_schema");
  await page.locator(".tool-catalog-item-main").filter({ hasText: "echo_schema" }).click();
  await page.locator(".tool-catalog-input-form").waitFor({ state: "visible" });
}

async function fillArguments(form) {
  const field = (path) => form.locator(`[data-field="${path}"]`);
  await field("text").fill("Saved tool inputs work");
  await field("count").fill("7");
  await field("enabled").check();
  await field("mode").selectOption("完整");
  await form.locator('[data-array-add="labels"]').click();
  await field("labels.0").fill("smoke");
  await field("nested.region").fill("local");
  await field("nested.weight").fill("1.25");
}

async function readArguments(form) {
  return {
    text: await form.locator('[data-field="text"]').inputValue(),
    count: Number(await form.locator('[data-field="count"]').inputValue()),
    enabled: await form.locator('[data-field="enabled"]').isChecked(),
    mode: await form.locator('[data-field="mode"]').inputValue(),
    labels: [await form.locator('[data-field="labels.0"]').inputValue()],
    nested: {
      region: await form.locator('[data-field="nested.region"]').inputValue(),
      weight: Number(await form.locator('[data-field="nested.weight"]').inputValue()),
    },
  };
}

async function saveWithPrompt(page, button, name) {
  const dialogPromise = page.waitForEvent("dialog");
  const clickPromise = button.click();
  const dialog = await dialogPromise;
  assert.equal(dialog.type(), "prompt", "saving a set asks for its name");
  await dialog.accept(name);
  await clickPromise;
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (app.exitCode !== null || app.signalCode !== null) {
      throw new Error(`The MCP bridge app exited early:\n${appOutput}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { }
    await delay(200);
  }
  throw new Error(`The MCP bridge app did not become ready after 60 seconds:\n${appOutput}`);
}

async function stopProcess(child) {
  signalProcessTree(child, "SIGTERM");
  if (child.exitCode === null && child.signalCode === null) {
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
  }
  signalProcessTree(child, "SIGKILL");
  if (child.exitCode === null && child.signalCode === null) {
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(1_000)]);
  }
}

function signalProcessTree(child, signal) {
  if (process.platform === "win32") {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (child.pid !== undefined) {
    try { process.kill(-child.pid, signal); } catch { }
  }
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("Could not choose a local smoke-test port");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
