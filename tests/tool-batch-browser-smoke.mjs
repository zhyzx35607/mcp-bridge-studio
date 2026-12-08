import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const baseDirectory = resolve(projectRoot, ".tmp");
await mkdir(baseDirectory, { recursive: true });
const workDirectory = await mkdtemp(resolve(baseDirectory, "tool-batch-smoke-"));
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const serverPath = resolve(projectRoot, "examples/tool-batch/server.mjs");
const library = resolve(projectRoot, "examples/tool-batch/library");
const importPath = resolve(workDirectory, "five-paths.csv");
const initialPaths = [
  "01-start-here.md",
  "02-field-notes.md",
  "03-safe-retries.md",
  "04-results.csv.md",
  "not-found.md",
];
await writeFile(importPath, `path\n${initialPaths.join("\n")}\n`, "utf8");
const child = spawn(process.execPath, ["--import", "tsx", resolve(projectRoot, "src/server.ts")], {
  cwd: workDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
child.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
child.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(projectRoot, ".tmp/playwright");
const { chromium } = await import("playwright");
let browser;

function signalProcessTree(target, signal) {
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* The process group may have exited. */ }
  }
}

async function request(path) {
  const response = await fetch(`${baseUrl}${path}`);
  assert.ok(response.ok, `${path} returned HTTP ${response.status}`);
  return response;
}

try {
  await waitForApp();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(baseUrl);
  await page.locator("#profile-name").fill("本地文件检索示例");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(`${serverPath}\n${library}`);
  await page.locator("#profile-cwd").fill(projectRoot);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent?.includes("Connected"), undefined, { timeout: 15_000 });

  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  const search = page.locator("#tool-catalog-search");
  await search.fill("read_file");
  const toolItem = page.locator(".tool-catalog-item").filter({ hasText: "read_file" });
  await toolItem.locator(".tool-catalog-item-main").click();
  await page.locator("#tool-catalog-detail h3").getByText("read_file", { exact: true }).waitFor();

  await page.locator(".tool-batch-toggle").click();
  await page.locator(".tool-batch-file-label input[type=file]").setInputFiles(importPath);
  await page.waitForFunction(() => document.querySelectorAll(".tool-batch-preview-row").length > 0 || document.querySelector(".tool-batch-message:not(.hidden)")?.textContent, undefined, { timeout: 10_000 });
  const importedRows = await page.locator(".tool-batch-preview-row").count();
  const previewHtml = await page.locator(".tool-batch-preview").evaluate((element) => element.outerHTML);
  assert.equal(importedRows, 5, `the browser imported all five CSV rows; status: ${await page.locator(".tool-batch-message").textContent()}; preview: ${previewHtml}`);
  assert.equal(await page.locator('[data-parameter="path"]').count(), 1, "the tool parameter has a visible column mapping");
  assert.equal(await page.locator('[data-default-for="path"]').count(), 1, "the parameter has a visible default-value control");
  const createResponsePromise = page.waitForResponse((response) => response.url() === `${baseUrl}/api/tool-batches` && response.request().method() === "POST");
  await page.getByRole("button", { name: "保存批次并查看确认" }).click();
  const createResponse = await createResponsePromise;
  assert.equal(createResponse.status(), 201, "the imported rows are saved as an unexecuted batch");
  const created = (await createResponse.json()).batch;
  assert.equal(created.rows.length, 5);
  assert.ok(created.rows.every((row) => row.status === "pending"), "importing does not call the tool");
  const confirmation = page.locator(".tool-batch-confirm");
  await confirmation.waitFor({ state: "visible" });
  assert.match(await confirmation.textContent(), /read_file.*本地文件检索示例.*5 行/);

  const firstRunPromise = page.waitForResponse((response) => response.url() === `${baseUrl}/api/tool-batches/${created.id}/run` && response.request().method() === "POST");
  await page.getByRole("button", { name: "确认并执行" }).click();
  const firstRunResponse = await firstRunPromise;
  assert.ok(firstRunResponse.ok(), `first batch run returned HTTP ${firstRunResponse.status()}`);
  const firstRun = (await firstRunResponse.json()).batch;
  assert.deepEqual(firstRun.rows.map((row) => row.status), ["success", "success", "success", "success", "failed"], "four real file reads succeed and the missing path fails");
  assert.match(firstRun.rows[0].textResult, /从一张表开始/);
  assert.ok(firstRun.rows[4].error, "the missing file error is shown on its row");
  const originalExecutions = firstRun.rows.slice(0, 4).map((row) => row.executedAt);

  const failedRow = page.locator(".tool-batch-result-row.failed");
  await failedRow.locator(".tool-batch-row-editor").fill(JSON.stringify({ path: "05-review-before-running.md" }, null, 2));
  await failedRow.locator("[data-rerun-index]").check();
  const rerunPromise = page.waitForResponse((response) => response.url() === `${baseUrl}/api/tool-batches/${created.id}/run` && response.request().method() === "POST");
  await page.getByRole("button", { name: "重跑所选失败行" }).click();
  const rerunResponse = await rerunPromise;
  assert.ok(rerunResponse.ok(), `selected row rerun returned HTTP ${rerunResponse.status()}`);
  const rerunRequest = JSON.parse(rerunResponse.request().postData());
  assert.deepEqual(rerunRequest.indices, [4], "the retry request includes only the selected failed row");
  assert.deepEqual(rerunRequest.updates, [{ index: 4, arguments: { path: "05-review-before-running.md" } }], "the corrected path is saved before retrying");
  const completed = (await rerunResponse.json()).batch;
  assert.ok(completed.rows.every((row) => row.status === "success"), "the corrected file read succeeds");
  assert.deepEqual(completed.rows.slice(0, 4).map((row) => row.executedAt), originalExecutions, "the other four MCP calls were not repeated");
  assert.match(completed.rows[4].textResult, /执行前确认/);

  const downloadPromise = page.waitForEvent("download");
  await page.locator(".tool-batch-download").click();
  const download = await downloadPromise;
  const csvPath = resolve(workDirectory, "results.csv");
  await download.saveAs(csvPath);
  const csv = await readFile(csvPath, "utf8");
  assert.match(csv, /参数：path/);
  assert.match(csv, /"05-review-before-running\.md"/);
  assert.match(csv, /05-review-before-running\.md/);
  assert.match(csv, /执行前确认/);
  assert.match(csv, /完整结果 JSON/);
  assert.equal((csv.match(/"success"/g) || []).length, 5, "downloaded CSV contains the full updated batch");

  const persisted = await (await request(`/api/tool-batches/${created.id}`)).json();
  assert.deepEqual(persisted.batch.rows.map((row) => row.status), ["success", "success", "success", "success", "success"]);
  await browser.close();
  console.log("工具批量运行浏览器冒烟通过：真实 MCP 服务器处理五行文件参数，失败行修正后仅重跑该行，并下载完整 CSV。");
} finally {
  await browser?.close().catch(() => {});
  if (child.exitCode === null) {
    signalProcessTree(child, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree(child, "SIGKILL");
  }
  await rm(workDirectory, { recursive: true, force: true });
  await rmdir(baseDirectory).catch(() => {});
}

async function waitForApp() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Node app exited early:\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* 应用还在启动。 */ }
    await delay(200);
  }
  throw new Error(`Node app did not become ready:\n${appOutput}`);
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
