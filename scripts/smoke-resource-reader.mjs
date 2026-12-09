import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = path.join(projectRoot, "examples/resource-reader/server.mjs");
const scratchRoot = path.join(projectRoot, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const workDirectory = await mkdtemp(path.join(scratchRoot, "resource-reader-smoke-"));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.join(scratchRoot, "playwright");
const { chromium } = await import("playwright");

const child = spawn(process.execPath, ["--import", "tsx", path.join(projectRoot, "src/server.ts"), "--port", "0"], {
  cwd: workDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: "0" },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
child.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
child.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
let browser;
let context;

function stopProcessTree(target, signal) {
  if (process.platform === "win32") {
    target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* The process group may already have exited. */ }
  }
}

async function startApp() {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Node app exited early:\n${appOutput}`);
    const match = appOutput.match(/MCP Connection Playground: (http:\/\/127\.0\.0\.1:\d+)/);
    if (match) return match[1];
    await delay(200);
  }
  throw new Error(`Node app did not become ready:\n${appOutput}`);
}

try {
  const origin = await startApp();
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(origin);
  const disconnectedRead = await page.request.post(`${origin}/api/resource-reader/read`, { data: { uri: "example://resource-reader/guide" } });
  assert.equal(disconnectedRead.status(), 409);
  assert.equal((await disconnectedRead.json()).error, "请先连接 MCP 服务器，再读取资源。", "未连接时的资源读取错误为简体中文");
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await page.locator("#connection-label").waitFor({ state: "visible" });
  await page.locator("#profile-name").fill("Resource reader smoke");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(exampleServer);
  await page.locator("#profile-cwd").fill(projectRoot);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent === "已连接", null, { timeout: 20_000 });
  const invalidRead = await page.request.post(`${origin}/api/resource-reader/read`, { data: { uri: "" } });
  assert.equal(invalidRead.status(), 400);
  assert.equal((await invalidRead.json()).error, "uri 必须是非空字符串。", "资源地址校验错误为简体中文");

  await page.locator("#tab-resources").click();
  const guide = page.locator('[data-resource-uri="example://resource-reader/guide"]');
  await guide.waitFor({ state: "visible" });
  await guide.click();
  const documentBody = page.locator(".resource-document");
  await documentBody.waitFor({ state: "visible" });
  assert.match(await page.locator(".resource-metadata").innerText(), /text\/markdown/, "the opened resource displays its returned MIME metadata");
  await page.getByText("This document comes from a connected MCP server.", { exact: false }).waitFor();
  assert.match(await documentBody.innerText(), /parameterized JSON resource/);

  const find = page.getByRole("searchbox", { name: "在文档中查找" });
  await find.fill("parameterized");
  await page.locator(".resource-document mark").first().waitFor({ state: "visible" });
  await page.getByRole("button", { name: /复制文本/ }).click();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /parameterized JSON resource/, "copy text transfers the document contents to the clipboard");
  await page.getByRole("button", { name: /复制 URI/ }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "example://resource-reader/guide", "copy URI transfers the resource URI to the clipboard");

  const guideDownload = page.locator("#resource-download");
  const [guideFile] = await Promise.all([page.waitForEvent("download"), guideDownload.click()]);
  const guidePath = path.join(workDirectory, guideFile.suggestedFilename());
  await guideFile.saveAs(guidePath);
  const downloadedGuide = await readFile(guidePath, "utf8");
  assert.match(downloadedGuide, /# Resource Reader Example/);
  assert.match(downloadedGuide, /parameterized JSON resource/);

  const profileTemplate = page.locator('[data-resource-template="example://resource-reader/people/{name}"]');
  await profileTemplate.waitFor({ state: "visible" });
  await profileTemplate.click();
  assert.match(await page.locator(".resource-metadata").innerText(), /application\/json/, "the template detail displays its advertised MIME type");
  await page.locator('#resource-template-form input[name="name"]').fill("Ada");
  await page.locator("#resource-read-template").click();
  await page.waitForFunction(() => document.querySelector(".resource-document")?.innerText.includes('"name": "Ada"'), null, { timeout: 10_000 });
  const profileText = await documentBody.innerText();
  assert.match(profileText, /"message": "Hello, Ada\."/);
  assert.match(profileText, /resource-reader-example/);

  const profileDownload = page.locator("#resource-download");
  const [profileFile] = await Promise.all([page.waitForEvent("download"), profileDownload.click()]);
  const profilePath = path.join(workDirectory, profileFile.suggestedFilename());
  await profileFile.saveAs(profilePath);
  const downloadedProfile = JSON.parse(await readFile(profilePath, "utf8"));
  assert.deepEqual(downloadedProfile, {
    name: "Ada",
    message: "Hello, Ada.",
    source: "resource-reader-example",
  }, "the download preserves the parameterized MCP resource content");
  await page.locator(".resource-reader-controls .copy-button").nth(1).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "example://resource-reader/people/Ada", "copy URI uses the expanded template URI");

  const cliList = spawnSync(process.execPath, ["--import", "tsx", path.join(projectRoot, "src/cli.ts"), "resources", "list"], {
    cwd: workDirectory,
    encoding: "utf8",
    timeout: 45_000,
  });
  assert.equal(cliList.status, 0, `the resource CLI lists the saved Studio connection: ${cliList.stderr}`);
  assert.match(cliList.stdout, /Binary archive/, "the CLI follows resource-list pagination");
  assert.match(cliList.stdout, /Person profile/, "the CLI includes resource templates");

  const cliRead = spawnSync(process.execPath, ["--import", "tsx", path.join(projectRoot, "src/cli.ts"), "resources", "read", "example://resource-reader/people/Ada"], {
    cwd: workDirectory,
    encoding: "utf8",
    timeout: 45_000,
  });
  assert.equal(cliRead.status, 0, `the resource CLI reads with the saved Studio profile: ${cliRead.stderr}`);
  assert.match(cliRead.stdout, /"message": "Hello, Ada\."/, "the CLI renders parameterized JSON as readable output");

  const recentProfile = page.locator(".recent-resource-link").filter({ hasText: "Person profile" }).first();
  await recentProfile.waitFor({ state: "visible" });
  await recentProfile.click();
  await page.waitForFunction(() => document.querySelector(".resource-document")?.innerText.includes('"name": "Ada"'), null, { timeout: 10_000 });

  await page.locator('[data-resource-uri="example://resource-reader/pixel.gif"]').click();
  const resourceImage = page.locator("img.resource-document-image");
  await page.waitForFunction(() => {
    const image = document.querySelector("img.resource-document-image");
    return image?.complete && image.naturalWidth > 0;
  }, null, { timeout: 10_000 });
  assert.equal(await resourceImage.evaluate((image) => image.naturalWidth), 1, "the returned GIF MIME type renders its image content inline");

  const archive = page.locator('[data-resource-uri="example://resource-reader/archive.bin"]');
  await archive.waitFor({ state: "visible" });
  await archive.click();
  const binaryDownload = page.locator(".resource-binary-download");
  await binaryDownload.waitFor({ state: "visible" });
  assert.equal(await page.locator(".resource-document").count(), 0, "an unknown binary MIME type is offered as a download instead of text");
  const [archiveFile] = await Promise.all([page.waitForEvent("download"), binaryDownload.click()]);
  const archivePath = path.join(workDirectory, archiveFile.suggestedFilename());
  await archiveFile.saveAs(archivePath);
  assert.deepEqual(await readFile(archivePath), Buffer.from([0, 1, 2, 3, 255]), "the binary download preserves the original bytes");

  await page.locator("#profile-args").fill(`${exampleServer}\n--empty`);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent === "已连接", null, { timeout: 20_000 });
  await page.locator(".catalog-empty").filter({ hasText: "This server has not advertised any resources yet." }).waitFor();
  assert.equal(await page.locator("#resource-count").innerText(), "0", "an empty advertised resource catalog renders with a zero count");

  console.log("Resource reader smoke passed: paginated catalogs, resource and template reads, URI copying, readable text and JSON, image preview, binary download, saved-profile CLI read, and empty catalogs.");
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (child.exitCode === null) {
    stopProcessTree(child, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2_000)]);
    stopProcessTree(child, "SIGKILL");
  }
  await rm(workDirectory, { recursive: true, force: true });
  await rmdir(scratchRoot).catch(() => {});
}
