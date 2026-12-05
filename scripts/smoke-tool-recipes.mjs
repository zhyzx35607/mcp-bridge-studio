import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/tool-recipes/server.mjs");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const workingDirectory = await mkdtemp(resolve(projectRoot, ".tool-recipes-smoke-"));
const sourcePath = resolve(workingDirectory, "input.txt");
const outputPath = resolve(workingDirectory, "output.txt");
await copyFile(resolve(projectRoot, "examples/tool-recipes/input.txt"), sourcePath);
const { chromium } = await import("playwright");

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
  if (process.platform === "win32") {
    target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); }
    catch { /* The process group may already have exited. */ }
  }
}

async function request(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${path} returned HTTP ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (app.exitCode !== null) throw new Error(`Node app exited early:\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) { ready = true; break; }
    } catch {
      // The HTTP listener is still starting.
    }
    await delay(200);
  }
  assert.ok(ready, `Node app did not become ready:\n${appOutput}`);
  const home = await fetch(baseUrl);
  assert.ok(home.ok, "the recipe application is served locally");

  const connected = await request("/api/playground/connect", {
    profile: {
      id: "tool-recipes-smoke",
      name: "Text-file recipe example",
      transport: "stdio",
      command: process.execPath,
      args: [exampleServer],
      cwd: projectRoot,
    },
  });
  assert.equal(connected.state?.connected, true, "the app connects to the example over real stdio MCP transport");
  const state = await request("/api/playground/state");
  const toolNames = state.tools.map((tool) => tool.name);
  assert.deepEqual(toolNames, ["read_text_file", "transform_text", "write_text_file"]);

  const inputs = { sourcePath, outputPath, prefix: "Recipe output: " };
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(baseUrl);
  await page.locator("#tool-recipes-tab").click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll("#recipe-tool-picker option")).some((option) => option.value === "read_text_file"));
  await page.locator("#recipe-name").fill("Prefix a text file");
  await page.locator("#recipe-description").fill("Read text, add a prefix, then write the result.");

  const recipeInputs = [
    ["sourcePath", "Source file"],
    ["outputPath", "Output file"],
    ["prefix", "Prefix"],
  ];
  for (const [index, [name, label]] of recipeInputs.entries()) {
    await page.locator("#recipe-add-input").click();
    let row = page.locator(".recipe-input-row").nth(index);
    await row.locator('[aria-label="Recipe input name"]').fill(name);
    await row.locator('[aria-label="Recipe input name"]').press("Tab");
    row = page.locator(".recipe-input-row").nth(index);
    await row.locator('[aria-label="Recipe input label"]').fill(label);
    await row.locator('[aria-label="Required input"]').check();
  }

  for (const tool of ["read_text_file", "transform_text", "write_text_file"]) {
    await page.locator("#recipe-tool-picker").selectOption(tool);
    await page.locator("#recipe-add-step").click();
  }
  await page.waitForFunction(() => document.querySelectorAll(".recipe-source-picker").length === 5);
  const sourceReference = JSON.stringify({ $input: "sourcePath" });
  const outputReference = JSON.stringify({ $input: "outputPath" });
  const prefixReference = JSON.stringify({ $input: "prefix" });
  const pickSource = async (index, value) => page.locator(".recipe-source-picker").nth(index).selectOption(value);
  await pickSource(0, sourceReference);
  const readTextReference = await page.locator(".recipe-source-picker").nth(1).locator("option").evaluateAll((options) =>
    options.find((option) => option.textContent?.includes("Step 1 · structuredContent.text"))?.value,
  );
  const transformedTextReference = await page.locator(".recipe-source-picker").nth(4).locator("option").evaluateAll((options) =>
    options.find((option) => option.textContent?.includes("Step 2 · structuredContent.transformedText"))?.value,
  );
  assert.ok(readTextReference, "the step 2 field picker contains the first tool's text output");
  assert.ok(transformedTextReference, "the step 3 field picker contains the transformed text output");
  await pickSource(1, readTextReference);
  await pickSource(2, prefixReference);
  await pickSource(3, outputReference);
  await pickSource(4, transformedTextReference);
  await page.locator("#save-recipe").click();
  const savedRecipeId = await page.locator("#saved-recipes").inputValue();
  assert.ok(savedRecipeId, "the recipe saves in browser storage");
  await page.locator("#new-recipe").click();
  await page.locator("#saved-recipes").selectOption(savedRecipeId);
  assert.equal(await page.locator("#recipe-name").inputValue(), "Prefix a text file", "the saved recipe reopens in the editor");
  const savedRecipe = await page.evaluate((id) => JSON.parse(localStorage.getItem("relay.tool-recipes.v1")).find((item) => item.id === id), savedRecipeId);
  const readId = savedRecipe.steps[0].id;
  const transformId = savedRecipe.steps[1].id;
  const pickerOptions = await page.locator(".recipe-source-picker").evaluateAll((pickers) =>
    pickers.flatMap((picker) => Array.from(picker.options, (option) => option.textContent || "")).join("\n"),
  );
  assert.match(pickerOptions, /structuredContent\.text/, "the field picker offers text returned by the first tool");
  assert.match(pickerOptions, /structuredContent\.transformedText/, "the field picker offers the transformed output field");

  for (const input of savedRecipe.inputs) {
    await page.locator(`[data-recipe-input="${input.name}"]`).fill(inputs[input.name]);
  }
  const sourceText = await readFile(sourcePath, "utf8");
  const expectedOutput = `${inputs.prefix}${sourceText}`;
  const expected = {
    [readId]: { path: sourcePath },
    [transformId]: { text: sourceText, prefix: inputs.prefix },
    [savedRecipe.steps[2].id]: { path: outputPath, text: expectedOutput },
  };
  await page.locator("#run-recipe").click();
  for (const [index, step] of savedRecipe.steps.entries()) {
    try {
      await page.locator("#recipe-confirm-dialog").waitFor({ state: "visible", timeout: 10_000 });
    } catch (error) {
      const notice = await page.locator("#tool-recipe-notice").textContent();
      throw new Error(`The recipe did not open a call confirmation (${await page.locator("#recipe-run-state").textContent()}): ${notice}\n${error instanceof Error ? error.message : error}`);
    }
    const shownArguments = JSON.parse(await page.locator("#recipe-confirm-arguments").textContent());
    assert.deepEqual(shownArguments, expected[step.id], `${step.tool} shows the resolved arguments before confirmation`);
    await page.locator("#recipe-confirm-call").click();
    await page.waitForFunction((expectedCount) => document.querySelectorAll("#recipe-results .workflow-output-card").length === expectedCount, index + 1);
    const card = page.locator("#recipe-results .workflow-output-card").nth(index);
    const actualArguments = JSON.parse(await card.locator(".workflow-result-details pre").first().textContent());
    assert.deepEqual(actualArguments, expected[step.id], `${step.tool} displays the arguments sent`);
    const actualResult = JSON.parse(await card.locator(".workflow-output").textContent());
    assert.equal(actualResult.isError, undefined, `${step.tool} returns a successful MCP result`);
    if (index === 0) assert.equal(actualResult.structuredContent.text, sourceText);
    if (index === 1) assert.equal(actualResult.structuredContent.transformedText, expectedOutput);
    if (index === 2) assert.equal(actualResult.structuredContent.outputPath, outputPath);
  }
  await page.waitForFunction(() => document.querySelector("#recipe-run-state")?.textContent?.includes("Complete"));
  const rendered = await page.locator("#recipe-results").innerText();
  assert.match(rendered, /read_text_file/);
  assert.match(rendered, /transform_text/);
  assert.match(rendered, /write_text_file/);
  assert.match(rendered, /Recipe output: The MCP recipe ran through a real stdio server\./);
  assert.match(rendered, new RegExp(outputPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(await readFile(outputPath, "utf8"), expectedOutput, "the final MCP call creates the transformed output file");

  await page.locator("#save-recipe").click();
  const [recipeDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#export-recipe").click(),
  ]);
  const exportedPath = resolve(workingDirectory, "exported-recipe.json");
  await recipeDownload.saveAs(exportedPath);
  assert.equal(JSON.parse(await readFile(exportedPath, "utf8")).name, await page.locator("#recipe-name").inputValue());

  const [resultDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#download-final-result").click(),
  ]);
  const finalResultPath = resolve(workingDirectory, "final-result.json");
  await resultDownload.saveAs(finalResultPath);
  assert.match(await readFile(finalResultPath, "utf8"), /outputPath/);

  await page.locator("#duplicate-recipe").click();
  await page.locator("#save-recipe").click();
  assert.equal(await page.locator("#saved-recipes option").count(), 3, "the duplicate saves alongside the original recipe");
  console.log("Tool recipes smoke passed: the app connected to a local stdio server, ran all three recipe calls, and wrote the expected output file.");
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (app.exitCode === null) {
    await fetch(`${baseUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
    signalProcessTree(app, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => app.once("exit", resolveExit)), delay(2000)]);
    signalProcessTree(app, "SIGKILL");
    if (app.exitCode === null) {
      await Promise.race([new Promise((resolveExit) => app.once("exit", resolveExit)), delay(2000)]);
    }
  }
  await rm(workingDirectory, { recursive: true, force: true });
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
