import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tsxLoader = createRequire(import.meta.url).resolve("tsx");
const tempRoot = resolve(process.env.TMPDIR || tmpdir());
const workDirectory = await mkdtemp(resolve(tempRoot, "tool-media-results-browser-smoke-"));
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const exampleServer = resolve(projectRoot, "examples/tool_media_results/server.mjs");
const imagePath = resolve(projectRoot, "examples/tool_media_results/assets/暮色山谷.png");
const audioPath = resolve(projectRoot, "examples/tool_media_results/assets/提示音.wav");
const unsupportedAudioPath = resolve(projectRoot, "examples/tool_media_results/assets/短音符.caf");
const app = spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts")], {
  cwd: workDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
app.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
app.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
const { chromium } = await import("playwright");
let browser;
let page;
const screenshotPath = process.env.TOOL_RESULT_PREVIEW_SCREENSHOT
  ? resolve(process.env.TOOL_RESULT_PREVIEW_SCREENSHOT)
  : null;

function signalProcessTree(target, signal) {
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* 进程组可能已退出。 */ }
  }
}

try {
  await waitForApp();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ acceptDownloads: true });
  page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const failedResponses = [];
  const externalResourceRequests = [];
  await page.addInitScript(() => { window.__mcpResourceExecuted = false; });
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 500) failedResponses.push(`${response.status()} ${response.url()}`);
  });
  page.on("request", (request) => {
    try {
      if (new URL(request.url()).hostname === "example.invalid") externalResourceRequests.push(request.url());
    } catch { /* 非 HTTP 请求不包含外部示例资源。 */ }
  });
  await page.goto(baseUrl);

  await page.locator("#profile-name").fill("媒体结果示例");
  await page.locator("#profile-command").fill(process.execPath);
  await page.locator("#profile-args").fill(exampleServer);
  await page.locator("#profile-cwd").fill(projectRoot);
  await page.locator("#connection-form").evaluate((form) => form.requestSubmit());
  try {
    await page.waitForFunction(() => document.querySelector("#connection-label")?.textContent?.includes("已连接"), undefined, { timeout: 45_000 });
  } catch (error) {
    const label = await page.locator("#connection-label").textContent().catch(() => "");
    const hint = await page.locator("#connection-hint").textContent().catch(() => "");
    throw new Error(`MCP 连接未完成（状态：${label}；提示：${hint}）\n${appOutput}`, { cause: error });
  }

  const galleryTool = page.locator(".tool-item").filter({ hasText: "show_media_gallery" });
  await galleryTool.waitFor({ state: "visible" });
  await galleryTool.click();
  await page.locator("#selected-name").getByText("show_media_gallery", { exact: true }).waitFor();
  const caption = page.locator("#field-caption");
  await caption.fill("由浏览器冒烟验证的说明文字。");
  const callResponsePromise = page.waitForResponse((response) => response.url() === `${baseUrl}/api/playground/tools/show_media_gallery/call` && response.request().method() === "POST");
  await page.locator("#run-button").click();
  const callResponse = await callResponsePromise;
  assert.ok(callResponse.ok(), `媒体工具调用返回 HTTP ${callResponse.status()}`);
  const payload = await callResponse.json();
  assert.equal(payload.result.content.length, 4, "真实 MCP 结果包含四个按顺序排列的内容块");
  assert.deepEqual(payload.result.content.map((item) => item.type), ["text", "image", "text", "audio"]);
  assert.equal(payload.media.length, 2, "服务端识别图片和音频媒体块");
  assert.deepEqual(payload.media.map((item) => item.contentIndex), [1, 3]);

  const blocks = page.locator("#result-content .output-block");
  await page.locator("#result-content .tool-media-image").waitFor({ state: "visible" });
  await page.locator("#result-content .tool-media-audio").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector("#result-content .tool-media-image")?.naturalWidth > 0);
  assert.equal(await blocks.count(), 4, "界面保持文字、图片、文字、音频顺序");
  assert.match(await blocks.nth(0).textContent(), /原创媒体示例/);
  assert.match(await blocks.nth(2).textContent(), /由浏览器冒烟验证/);
  assert.match(await blocks.nth(1).textContent(), /image\/png/);
  assert.match(await blocks.nth(3).textContent(), /audio\/wav/);
  assert.match(await blocks.nth(1).locator(".tool-media-info").textContent(), /暮色山谷-[a-f0-9]{8}\.png.*image\/png.*2\.1 KB/);
  assert.match(await blocks.nth(3).locator(".tool-media-info").textContent(), /提示音-[a-f0-9]{8}\.wav.*audio\/wav.*58 KB/);
  assert.equal(await page.locator("#raw-result-details").isVisible(), true, "保留原始 JSON 结果入口");
  await page.locator("#raw-result-details").locator("summary").click();
  await page.waitForFunction(() => document.querySelector("#raw-result-json")?.textContent?.includes("iVBORw0KGgo"));
  assert.deepEqual(JSON.parse(await page.locator("#raw-result-json").textContent()), payload.result, "原始 JSON 与真实 MCP 返回值完全一致，包含内容顺序和媒体原始数据");

  const imageUrl = new URL(await page.locator(".tool-media-image").getAttribute("src"), baseUrl).href;
  const audioUrl = new URL(await page.locator(".tool-media-audio source").getAttribute("src"), baseUrl).href;
  await assertMediaResponse(imageUrl, imagePath, "image/png", "inline");
  await assertMediaResponse(audioUrl, audioPath, "audio/wav", "inline");
  const imageDownloadUrl = new URL(await blocks.nth(1).locator(".tool-media-download").getAttribute("href"), baseUrl).href;
  const audioDownloadUrl = new URL(await blocks.nth(3).locator(".tool-media-download").getAttribute("href"), baseUrl).href;
  await assertMediaResponse(imageDownloadUrl, imagePath, "image/png", "attachment");
  await assertMediaResponse(audioDownloadUrl, audioPath, "audio/wav", "attachment");
  for (const [blockIndex, expectedPath, extension] of [[1, imagePath, ".png"], [3, audioPath, ".wav"]]) {
    const downloadPromise = page.waitForEvent("download");
    await blocks.nth(blockIndex).locator(".tool-media-download").click();
    const download = await downloadPromise;
    assert.ok(download.suggestedFilename().endsWith(extension), "结果页下载文件名保留原始格式");
    assert.deepEqual(await readFile(await download.path()), await readFile(expectedPath), "结果页下载字节与示例服务器源文件一致");
  }

  const audio = page.locator(".tool-media-audio");
  await audio.evaluate(async (element) => {
    element.muted = true;
    await element.play();
  });
  await page.waitForFunction(() => {
    const element = document.querySelector(".tool-media-audio");
    return Boolean(element && (element.currentTime > 0.05 || element.ended));
  }, undefined, { timeout: 5_000 });
  assert.ok(await audio.evaluate((element) => element.currentTime > 0.05 || element.ended), "浏览器实际开始播放短音频");

  await page.locator("#field-includeUnsupportedContent").check();
  const extendedCallPromise = page.waitForResponse((response) => response.url() === `${baseUrl}/api/playground/tools/show_media_gallery/call` && response.request().method() === "POST");
  await page.locator("#run-button").click();
  const extendedCall = await extendedCallPromise;
  assert.ok(extendedCall.ok(), `包含扩展内容的媒体工具调用返回 HTTP ${extendedCall.status()}`);
  const extendedPayload = await extendedCall.json();
  await assertExtendedContentResult({
    page,
    payload: extendedPayload,
    blocks: page.locator("#result-content .output-block"),
    rawDetails: page.locator("#raw-result-details"),
    rawJson: page.locator("#raw-result-json"),
    brokenImageNote: "图片预览加载失败（image/png），请展开原始 JSON 结果查看内容。",
  });
  await assertBrokenImageResponse(extendedPayload.media[2], baseUrl);
  await saveScreenshot(page, screenshotPath);

  await galleryTool.click();
  const textTool = page.locator(".tool-item").filter({ hasText: "get_text_note" });
  await textTool.click();
  await page.locator("#selected-name").getByText("get_text_note", { exact: true }).waitFor();
  const textCallPromise = page.waitForResponse((response) => response.url() === `${baseUrl}/api/playground/tools/get_text_note/call` && response.request().method() === "POST");
  await page.locator("#run-button").click();
  const textCall = await textCallPromise;
  assert.ok(textCall.ok(), `纯文字工具调用返回 HTTP ${textCall.status()}`);
  await page.locator("#result-content .output-text").getByText("纯文字工具结果仍可按普通 MCP 文本内容查看。", { exact: true }).waitFor();
  assert.equal(await page.locator("#result-content .tool-media-image, #result-content .tool-media-audio").count(), 0, "纯文字结果不生成媒体控件");

  const saveProfilePromise = page.waitForResponse((response) => response.url() === `${baseUrl}/api/connections` && response.request().method() === "POST");
  await page.locator("#save-profile").click();
  const saveProfileResponse = await saveProfilePromise;
  assert.ok(saveProfileResponse.ok(), `保存媒体示例连接返回 HTTP ${saveProfileResponse.status()}`);
  const savedProfile = (await saveProfileResponse.json()).connection;
  assert.ok(savedProfile?.id, "媒体示例连接已保存，可从工具目录接入");

  await page.locator("#tool-catalog-tab").click();
  await page.locator("#tool-catalog-view").waitFor({ state: "visible" });
  await page.locator("#tool-catalog-profile").selectOption(savedProfile.id);
  const catalogConnectPromise = page.waitForResponse((response) => response.url() === `${baseUrl}/api/playground/connect/add` && response.request().method() === "POST");
  await page.locator("#tool-catalog-connect-button").click();
  const catalogConnectResponse = await catalogConnectPromise;
  assert.ok(catalogConnectResponse.ok(), `工具目录连接返回 HTTP ${catalogConnectResponse.status()}`);
  await page.waitForFunction(() => document.querySelector(".tool-catalog-heading p")?.textContent?.includes("1 个已连接服务器"), undefined, { timeout: 45_000 });

  await page.locator("#tool-catalog-search").fill("show_media_gallery");
  const catalogGalleryTool = page.locator(".tool-catalog-item").filter({ hasText: "show_media_gallery" });
  await catalogGalleryTool.locator(".tool-catalog-item-main").click();
  await page.locator("#tool-catalog-detail h3").getByText("show_media_gallery", { exact: true }).waitFor();
  await page.locator('#tool-catalog-detail [data-field="caption"]').fill("目录详情中的媒体调用说明。");
  const catalogCallPromise = page.waitForResponse((response) => response.url().includes(`/api/tool-catalog/${encodeURIComponent(savedProfile.id)}/show_media_gallery/call`) && response.request().method() === "POST");
  await page.locator("#tool-catalog-detail .tool-catalog-run-actions button[type=submit]").click();
  const catalogCallResponse = await catalogCallPromise;
  assert.ok(catalogCallResponse.ok(), `目录详情媒体工具调用返回 HTTP ${catalogCallResponse.status()}`);
  const catalogPayload = await catalogCallResponse.json();
  assert.deepEqual(catalogPayload.result.content.map((item) => item.type), ["text", "image", "text", "audio"], "工具目录收到真实 MCP 返回的混合内容顺序");
  assert.equal(catalogPayload.media.length, 2, "工具目录识别两类媒体内容块");
  assert.deepEqual(catalogPayload.media.map((item) => item.contentIndex), [1, 3]);

  const catalogResult = page.locator("#tool-catalog-detail .tool-catalog-run-result");
  const catalogBlocks = catalogResult.locator("[data-call-content] .output-block");
  await catalogResult.locator("[data-call-content] .tool-media-image").waitFor({ state: "visible" });
  await catalogResult.locator("[data-call-content] .tool-media-audio").waitFor({ state: "visible" });
  assert.equal(await catalogBlocks.count(), 4, "目录详情按原顺序呈现文字、图片、文字和音频");
  assert.match(await catalogBlocks.nth(0).textContent(), /原创媒体示例/);
  assert.match(await catalogBlocks.nth(1).textContent(), /image\/png/);
  assert.match(await catalogBlocks.nth(2).textContent(), /目录详情中的媒体调用说明/);
  assert.match(await catalogBlocks.nth(3).textContent(), /audio\/wav/);
  const catalogImageButton = catalogBlocks.nth(1).locator(".result-image-button");
  assert.match(await catalogImageButton.getAttribute("aria-label"), /^放大查看/);
  await catalogImageButton.click();
  await page.locator("#artifact-viewer").waitFor({ state: "visible" });
  await page.locator("#artifact-viewer .artifact-zoom-slider").evaluate((slider) => {
    slider.value = "150";
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.equal(await page.locator("#artifact-viewer .artifact-viewer-image").evaluate((image) => image.style.transform), "scale(1.5)", "目录结果图片可打开并放大预览");
  await page.locator("#close-artifact-dialog").click();
  await page.locator("#artifact-viewer").waitFor({ state: "hidden" });
  const catalogImageUrl = new URL(await catalogResult.locator(".tool-media-image").getAttribute("src"), baseUrl).href;
  const catalogAudioUrl = new URL(await catalogResult.locator(".tool-media-audio source").getAttribute("src"), baseUrl).href;
  await assertMediaResponse(catalogImageUrl, imagePath, "image/png", "inline");
  await assertMediaResponse(catalogAudioUrl, audioPath, "audio/wav", "inline");
  for (const [blockIndex, expectedPath, mimeType] of [[1, imagePath, "image/png"], [3, audioPath, "audio/wav"]]) {
    const downloadLink = catalogBlocks.nth(blockIndex).locator(".tool-media-download");
    const downloadUrl = new URL(await downloadLink.getAttribute("href"), baseUrl).href;
    await assertMediaResponse(downloadUrl, expectedPath, mimeType, "attachment");
    const catalogDownloadPromise = page.waitForEvent("download");
    await downloadLink.click();
    const catalogDownload = await catalogDownloadPromise;
    assert.deepEqual(await readFile(await catalogDownload.path()), await readFile(expectedPath), "目录详情下载的媒体字节与服务器原始文件一致");
  }
  const catalogAudio = catalogResult.locator(".tool-media-audio");
  await catalogAudio.evaluate(async (element) => {
    element.muted = true;
    await element.play();
  });
  await page.waitForFunction(() => {
    const element = document.querySelector("#tool-catalog-detail .tool-media-audio");
    return Boolean(element && (element.currentTime > 0.05 || element.ended));
  }, undefined, { timeout: 5_000 });
  assert.ok(await catalogAudio.evaluate((element) => element.currentTime > 0.05 || element.ended), "工具目录详情中的音频实际开始播放");
  await catalogResult.locator(".tool-catalog-raw-result summary").click();
  await page.waitForFunction(() => document.querySelector("#tool-catalog-detail [data-raw-result]")?.textContent?.includes("iVBORw0KGgo"));

  await page.locator('#tool-catalog-detail [data-field="includeUnsupportedContent"]').check();
  const extendedCatalogCallPromise = page.waitForResponse((response) => response.url().includes(`/api/tool-catalog/${encodeURIComponent(savedProfile.id)}/show_media_gallery/call`) && response.request().method() === "POST");
  await page.locator("#tool-catalog-detail .tool-catalog-run-actions button[type=submit]").click();
  const extendedCatalogCallResponse = await extendedCatalogCallPromise;
  assert.ok(extendedCatalogCallResponse.ok(), `目录详情包含扩展内容的调用返回 HTTP ${extendedCatalogCallResponse.status()}`);
  const extendedCatalogPayload = await extendedCatalogCallResponse.json();
  await assertExtendedContentResult({
    page,
    payload: extendedCatalogPayload,
    blocks: catalogResult.locator("[data-call-content] .output-block"),
    rawDetails: catalogResult.locator(".tool-catalog-raw-result"),
    rawJson: catalogResult.locator("[data-raw-result]"),
    brokenImageNote: "图片预览加载失败（image/png），请展开原始结果查看内容。",
  });
  await assertBrokenImageResponse(extendedCatalogPayload.media[2], baseUrl);

  const unsupportedAudioTool = page.locator(".tool-item").filter({ hasText: "get_unsupported_audio" });
  await unsupportedAudioTool.click();
  await page.locator("#selected-name").getByText("get_unsupported_audio", { exact: true }).waitFor();
  const unsupportedCallPromise = page.waitForResponse((response) => response.url() === `${baseUrl}/api/playground/tools/get_unsupported_audio/call` && response.request().method() === "POST");
  await page.locator("#run-button").click();
  const unsupportedCall = await unsupportedCallPromise;
  assert.ok(unsupportedCall.ok(), `不支持播放的音频工具调用返回 HTTP ${unsupportedCall.status()}`);
  const unsupportedPayload = await unsupportedCall.json();
  assert.equal(unsupportedPayload.result.content[0].type, "audio", "真实 MCP 结果返回音频内容块");
  assert.equal(unsupportedPayload.result.content[0].mimeType, "audio/x-caf", "保留服务器返回的音频 MIME 类型");
  assert.equal(unsupportedPayload.media.length, 1, "服务端识别不受浏览器支持的音频内容块");
  const unsupportedAudio = page.locator("#result-content .tool-media-audio");
  await unsupportedAudio.waitFor({ state: "visible" });
  assert.equal(await unsupportedAudio.evaluate((element) => element.canPlayType("audio/x-caf")), "", "浏览器报告无法播放 CAF 音频");
  await page.locator("#result-content .tool-media-note").getByText("当前浏览器无法播放此音频，请下载原始文件。", { exact: true }).waitFor();
  const unsupportedAudioDownloadUrl = new URL(await page.locator("#result-content .tool-media-download").getAttribute("href"), baseUrl).href;
  await assertMediaResponse(unsupportedAudioDownloadUrl, unsupportedAudioPath, "audio/x-caf", "attachment");
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#result-content .tool-media-download").click();
  const download = await downloadPromise;
  assert.match(download.suggestedFilename(), /\.caf$/, "下载文件扩展名与音频格式一致");
  assert.deepEqual(await readFile(await download.path()), await readFile(unsupportedAudioPath), "浏览器下载文件与示例服务器的 CAF 原始文件字节一致");

  assert.deepEqual(externalResourceRequests, [], "工具结果没有请求 example.invalid 的资源");
  assert.equal(await page.evaluate(() => window.__mcpResourceExecuted), false, "嵌入 HTML 中的脚本没有执行");
  assert.deepEqual(consoleErrors, [], "浏览器没有 console.error");
  assert.deepEqual(pageErrors, [], "页面没有未处理异常");
  assert.deepEqual(failedResponses, [], "页面没有 HTTP 5xx 响应");
  await browser.close();
  console.log(`工具媒体结果浏览器冒烟通过：验证真实 MCP 媒体调用、未知内容回退、损坏图片提示、原始 JSON、播放和下载${screenshotPath ? `，截图已保存至 ${screenshotPath}` : ""}。`);
} catch (error) {
  await saveScreenshot(page, screenshotPath).catch(() => {});
  throw error;
} finally {
  await browser?.close().catch(() => {});
  if (app.exitCode === null) {
    signalProcessTree(app, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => app.once("exit", resolveExit)), delay(2_000)]);
    signalProcessTree(app, "SIGKILL");
  }
  await rm(workDirectory, { recursive: true, force: true });
}

async function assertMediaResponse(url, expectedPath, mimeType, disposition) {
  const response = await fetch(url);
  assert.equal(response.status, 200, `${url} 返回媒体内容`);
  assert.equal(response.headers.get("content-type"), mimeType, `${url} 保留真实 MIME 类型`);
  assert.match(response.headers.get("content-disposition") || "", new RegExp(`^${disposition}`), `${url} 的处置方式正确`);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(expectedPath), `${url} 字节与示例服务器原始文件一致`);
}

async function assertExtendedContentResult({ page, payload, blocks, rawDetails, rawJson, brokenImageNote }) {
  const expectedTypes = ["text", "image", "text", "audio", "resource_link", "resource", "image"];
  assert.deepEqual(payload.result.content.map((item) => item.type), expectedTypes, "真实 MCP 调用按顺序返回媒体、未知类型和损坏图片内容块");
  assert.equal(payload.media.length, 3, "服务端为两张图片和音频生成媒体描述");
  assert.deepEqual(payload.media.map((item) => item.contentIndex), [1, 3, 6]);
  assert.equal(await blocks.count(), expectedTypes.length, "页面按服务端顺序呈现全部七个内容块");
  assert.deepEqual(await blocks.evaluateAll((elements) => elements.map((element) => element.dataset.contentIndex)), expectedTypes.map((_, index) => String(index)), "每个结果块保留原始内容索引");

  for (const index of [4, 5]) {
    const item = payload.result.content[index];
    const block = blocks.nth(index);
    assert.equal(await block.locator(".output-label").textContent(), `${item.type} 内容`, "未知 MCP 内容类型使用通用标题");
    const rawBlock = block.locator("pre.output-text, pre.output-json");
    assert.deepEqual(JSON.parse(await rawBlock.textContent()), item, "未知 MCP 内容块以完整 JSON 回退呈现");
    assert.equal(await block.locator("script").count(), 0, "嵌入 HTML 作为文本展示，没有创建可执行脚本元素");
  }

  await blocks.nth(6).locator(".tool-media-note").getByText(brokenImageNote, { exact: true }).waitFor({ state: "visible" });
  await rawDetails.locator("summary").click();
  const rawJsonSelector = await rawJson.getAttribute("id")
    ? `#${await rawJson.getAttribute("id")}`
    : "[data-raw-result]";
  await page.waitForFunction(({ selector, expected }) => {
    return document.querySelector(selector)?.textContent === expected;
  }, {
    selector: rawJsonSelector,
    expected: JSON.stringify(payload.result, null, 2),
  });
  assert.deepEqual(JSON.parse(await rawJson.textContent()), payload.result, "展开的原始 JSON 与 MCP 结果逐字段完全一致");
  await rawDetails.locator("summary").click();
  assert.equal(await rawDetails.evaluate((details) => details.open), false, "原始结果入口可以收起");
  assert.equal(await page.evaluate(() => window.__mcpResourceExecuted), false, "嵌入 HTML 的脚本没有修改页面状态");
}

async function assertBrokenImageResponse(media, origin) {
  const response = await fetch(new URL(media.previewUrl, origin));
  assert.equal(response.status, 200, "损坏图片仍从本地媒体端点正常返回");
  assert.equal(response.headers.get("content-type"), "image/png", "损坏图片端点保留图片 MIME 类型");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from("YQ==", "base64"), "损坏图片测试数据确实无法解码为 PNG");
}

async function saveScreenshot(page, destination) {
  if (!page || !destination) return;
  await mkdir(dirname(destination), { recursive: true });
  const result = page.locator("#result-content");
  if (await result.isVisible()) await result.screenshot({ path: destination });
  else await page.screenshot({ path: destination, fullPage: true });
}

async function waitForApp() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (app.exitCode !== null) throw new Error(`Node 应用提前退出：\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* 应用仍在启动。 */ }
    await delay(200);
  }
  throw new Error(`Node 应用未就绪：\n${appOutput}`);
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("无法选择本地冒烟测试端口");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
