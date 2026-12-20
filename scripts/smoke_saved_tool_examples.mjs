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
const serverName = "Saved tool examples smoke";
const presetName = "Saved echo example";
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const workDirectory = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "mcp-saved-tool-examples-smoke-"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= "/root/.cache/ms-playwright";

let app;
let browser;
let serverId;
let appOutput = "";

try {
  const { chromium } = await import("playwright");
  app = await startApp();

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
  assert.ok(serverId, "the connected local MCP server has a persisted profile id");
  await page.waitForFunction(
    () => document.querySelector("#connection-label")?.textContent?.includes("已连接"),
    undefined,
    { timeout: 60_000 },
  );

  await openEchoTool(page);
  const form = page.locator(".tool-catalog-input-form");
  await fillArguments(form);
  const originalArguments = {
    text: "Saved tool examples work",
    count: 7,
    enabled: true,
    mode: "完整",
    labels: ["smoke"],
    nested: { region: "local", weight: 1.25 },
  };
  await saveWithPrompt(page, form.locator("[data-save-tool-preset]"), presetName);
  await form.locator("[data-tool-preset-select] option").filter({ hasText: presetName }).waitFor({ state: "attached" });

  await disconnectProfile(app, serverId);
  await stopApp(app);
  app = await startApp();
  await reconnectProfile(serverId);
  await page.goto(baseUrl);
  await page.waitForFunction(
    () => document.querySelector("#connection-label")?.textContent?.includes("已连接"),
    undefined,
    { timeout: 60_000 },
  );

  await openEchoTool(page);
  const reopenedForm = page.locator(".tool-catalog-input-form");
  const presetSelect = reopenedForm.locator("[data-tool-preset-select]");
  await presetSelect.locator("option").filter({ hasText: presetName }).waitFor({ state: "attached" });
  await presetSelect.selectOption({ label: presetName });
  await reopenedForm.locator("[data-apply-tool-preset]").click();
  await page.waitForFunction(
    () => document.querySelector('.tool-catalog-input-form [data-field="text"]')?.value === "Saved tool examples work",
  );
  assert.deepEqual(await readArguments(reopenedForm), originalArguments, "the saved example survives a workbench restart");

  const updatedArguments = {
    text: "Updated saved tool example",
    count: 11,
    enabled: false,
    mode: "快速",
    labels: ["edited"],
    nested: { region: "restart", weight: 2.5 },
  };
  await fillUpdatedArguments(reopenedForm);
  const updateUrl = `${baseUrl}/api/tool-form-presets/`;
  const updateResponsePromise = page.waitForResponse((response) =>
    response.url().startsWith(updateUrl) && response.request().method() === "PATCH");
  await reopenedForm.locator("[data-update-tool-preset]").click();
  const updateResponse = await updateResponsePromise;
  assert.ok(updateResponse.ok(), `updating the saved example returned HTTP ${updateResponse.status()}`);
  const updatePayload = await updateResponse.json();
  assert.deepEqual(updatePayload.preset.arguments, updatedArguments, "the edited input replaces the stored example");
  assert.deepEqual(await readArguments(reopenedForm), updatedArguments);
  await reopenedForm.locator('[data-field="text"]').fill("Unpersisted edit");
  await reopenedForm.locator('[data-field="count"]').fill("99");
  await presetSelect.selectOption({ label: presetName });
  await reopenedForm.locator("[data-apply-tool-preset]").click();
  await page.waitForFunction(
    () => document.querySelector('.tool-catalog-input-form [data-field="text"]')?.value === "Updated saved tool example",
  );
  assert.deepEqual(await readArguments(reopenedForm), updatedArguments, "the updated example can be loaded back into the form");

  const callUrl = `${baseUrl}/api/tool-catalog/${encodeURIComponent(serverId)}/echo_schema/call`;
  const callResponsePromise = page.waitForResponse((response) => response.url() === callUrl);
  await reopenedForm.locator("button[type=submit]").click();
  const callResponse = await callResponsePromise;
  assert.ok(callResponse.ok(), `the edited arguments returned HTTP ${callResponse.status()}`);
  const call = await callResponse.json();
  assert.deepEqual(JSON.parse(callResponse.request().postData()).arguments, updatedArguments);
  assert.deepEqual(call.result.structuredContent.received, updatedArguments, "the MCP server receives the updated saved arguments");
  await page.locator(".tool-catalog-run-result [data-call-content]").getByText("已收到表单参数。", { exact: true }).waitFor();

  const deleteConfirmationPromise = page.waitForEvent("dialog");
  const deleteClickPromise = reopenedForm.locator("[data-delete-tool-preset]").click();
  const deleteConfirmation = await deleteConfirmationPromise;
  assert.equal(deleteConfirmation.type(), "confirm", "deleting a saved example asks for confirmation");
  await deleteConfirmation.accept();
  await deleteClickPromise;
  await presetSelect.locator("option").filter({ hasText: presetName }).waitFor({ state: "detached" });

  await disconnectProfile(app, serverId);
  await stopApp(app);
  app = await startApp();
  await reconnectProfile(serverId);
  await page.goto(baseUrl);
  await page.waitForFunction(
    () => document.querySelector("#connection-label")?.textContent?.includes("已连接"),
    undefined,
    { timeout: 60_000 },
  );
  await openEchoTool(page);
  const deletedPreset = page.locator(".tool-catalog-input-form [data-tool-preset-select] option").filter({ hasText: presetName });
  assert.equal(await deletedPreset.count(), 0, "the deleted example stays absent after another workbench restart");

  assert.deepEqual(consoleErrors, [], "the browser console has no errors");
  assert.deepEqual(pageErrors, [], "the page has no uncaught errors");
  assert.deepEqual(serverErrors, [], "the browser receives no HTTP 5xx responses");
  console.log("Saved tool examples browser smoke passed: persisted, reconnected after restart, loaded, updated and replayed an example, then verified deletion after another restart.");
} finally {
  await browser?.close().catch(() => {});
  if (app) {
    if (serverId) await disconnectProfile(app, serverId).catch(() => {});
    await stopApp(app);
  }
  await rm(workDirectory, { recursive: true, force: true });
}

async function startApp() {
  const child = spawn(process.execPath, ["--import", tsxLoader, appEntry], {
    cwd: workDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  await waitForApp(child);
  return child;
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
  await field("text").fill("Saved tool examples work");
  await field("count").fill("7");
  await field("enabled").check();
  await field("mode").selectOption("完整");
  await form.locator('[data-array-add="labels"]').click();
  await field("labels.0").fill("smoke");
  await field("nested.region").fill("local");
  await field("nested.weight").fill("1.25");
}

async function fillUpdatedArguments(form) {
  const field = (path) => form.locator(`[data-field="${path}"]`);
  await field("text").fill("Updated saved tool example");
  await field("count").fill("11");
  await field("enabled").uncheck();
  await field("mode").selectOption("快速");
  await field("labels.0").fill("edited");
  await field("nested.region").fill("restart");
  await field("nested.weight").fill("2.5");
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
  assert.equal(dialog.type(), "prompt", "saving an example asks for its name");
  await dialog.accept(name);
  await clickPromise;
}

async function disconnectProfile(child, profileId) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const response = await fetch(`${baseUrl}/api/playground/disconnect/${encodeURIComponent(profileId)}`, {
    method: "POST",
    signal: AbortSignal.timeout(5_000),
  });
  assert.ok(response.ok, `disconnecting the local MCP server returned HTTP ${response.status}`);
}

async function reconnectProfile(profileId) {
  const response = await fetch(`${baseUrl}/api/connections/${encodeURIComponent(profileId)}/connect`, {
    method: "POST",
    body: "{}",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(60_000),
  });
  assert.ok(response.ok, `reconnecting the saved local MCP server returned HTTP ${response.status}`);
  const payload = await response.json();
  assert.ok(payload.state?.connections?.some((connection) => connection.id === profileId && connection.status === "connected"),
    "the saved local MCP server reconnects after the workbench restart");
}

async function waitForApp(child) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null) {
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

async function stopApp(child) {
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
