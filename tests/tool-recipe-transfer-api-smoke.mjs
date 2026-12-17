import assert from "node:assert/strict";
import express from "express";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRecipeDefinitionsRouter } from "../src/tool_recipes/router.ts";
import { RecipeDefinitionStore } from "../src/tool_recipes/definition_store.ts";

const temporaryRoot = process.env.TMPDIR || os.tmpdir();
const storageDirectory = await mkdtemp(path.join(temporaryRoot, "mcp-bridge-studio-tool-recipe-transfer-"));
const recipeDefinition = {
  id: "portable-recipe-source",
  name: "Read and summarize a file",
  description: "Reads a file, then summarizes its contents.",
  inputs: [{ name: "sourcePath", label: "Source path", type: "string", required: true }],
  steps: [
    { id: "read", tool: "read_text_file", arguments: { path: { $input: "sourcePath" } } },
    {
      id: "summarize",
      tool: "summarize_text",
      arguments: { text: { $step: "read", path: "structuredContent.text" } },
    },
  ],
};

const app = express();
app.use(express.json());
app.use("/api/tool-recipes", createRecipeDefinitionsRouter(storageDirectory));

const server = app.listen(0, "127.0.0.1");
await new Promise((resolve, reject) => {
  server.once("listening", resolve);
  server.once("error", reject);
});
const address = server.address();
assert.ok(address && typeof address === "object");
const baseUrl = `http://127.0.0.1:${address.port}/api/tool-recipes`;

async function request(pathname, method, body) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { response, payload: await response.json() };
}

try {
  const created = await request("/", "POST", {
    recipe: {
      ...recipeDefinition,
      inputs: recipeDefinition.inputs.map((input) => ({ ...input, credential: "source-secret" })),
      steps: recipeDefinition.steps.map((step) => ({ ...step, connection: { id: "stale-source" } })),
      connection: { id: "source-server", name: "Source server" },
      executionResults: { read: { structuredContent: { text: "private output" } } },
    },
  });
  assert.equal(created.response.status, 201);
  assert.deepEqual(created.payload.recipe, recipeDefinition, "saved multi-step recipes contain their portable definition only");

  const exportResponse = await fetch(`${baseUrl}/${encodeURIComponent(recipeDefinition.id)}/export`);
  assert.equal(exportResponse.status, 200);
  assert.match(exportResponse.headers.get("content-type") ?? "", /application\/json/i);
  const exportedRecipe = await exportResponse.json();
  assert.deepEqual(exportedRecipe, recipeDefinition, "export preserves the complete multi-step definition and no runtime metadata");
  assert.equal(Object.hasOwn(exportedRecipe, "connection"), false, "exports do not contain a source connection");
  assert.equal(Object.hasOwn(exportedRecipe, "executionResults"), false, "exports do not contain execution results");

  const imported = await request("/import", "POST", {
    recipe: {
      ...exportedRecipe,
      inputs: exportedRecipe.inputs.map((input) => ({ ...input, credential: "imported-secret" })),
      steps: exportedRecipe.steps.map((step) => ({ ...step, connection: { id: "stale-import-source" } })),
      connection: { id: "imported-source-server" },
      executionResults: { read: { structuredContent: { text: "private imported output" } } },
    },
  });
  assert.equal(imported.response.status, 201);
  assert.notEqual(imported.payload.recipe.id, recipeDefinition.id, "import assigns a new local ID when the source ID already exists");
  assert.deepEqual(
    { ...imported.payload.recipe, id: recipeDefinition.id },
    recipeDefinition,
    "import preserves the definition while creating a distinct local recipe",
  );

  const localStore = new RecipeDefinitionStore(storageDirectory);
  const localRecipes = await localStore.list();
  assert.equal(localRecipes.length, 2, "import creates a second local storage entry");
  assert.ok(localRecipes.some((recipe) => recipe.id === imported.payload.recipe.id), "the imported ID is persisted locally");
  assert.deepEqual(await localStore.get(imported.payload.recipe.id), imported.payload.recipe);

  const idlessRecipe = { ...recipeDefinition };
  delete idlessRecipe.id;
  const idlessImport = await request("/import", "POST", { recipe: idlessRecipe });
  assert.equal(idlessImport.response.status, 201);
  assert.equal(typeof idlessImport.payload.recipe.id, "string");
  assert.ok(idlessImport.payload.recipe.id.length > 0, "import assigns a local ID when the source definition has none");
  assert.deepEqual(
    { ...idlessImport.payload.recipe, id: recipeDefinition.id },
    recipeDefinition,
    "an ID-less import preserves the recipe definition",
  );

  const invalidImport = await request("/import", "POST", {
    recipe: { id: "empty-recipe", name: "Empty recipe", inputs: [], steps: [] },
  });
  assert.equal(invalidImport.response.status, 400);
  assert.equal(typeof invalidImport.payload.error, "string");
  assert.match(invalidImport.payload.error, /步骤|step/i, "invalid definitions return a specific validation error");

  const unsupportedResponse = await fetch(`${baseUrl}/import`, {
    method: "POST",
    headers: { "content-type": "application/xml" },
    body: "<tool-recipe />",
  });
  assert.ok([400, 415].includes(unsupportedResponse.status), "unsupported file formats are rejected as client errors");
  const unsupportedPayload = await unsupportedResponse.json();
  assert.equal(typeof unsupportedPayload.error, "string");
  assert.ok(unsupportedPayload.error.trim().length > 0, "unsupported files return a readable error instead of a silent failure");
  assert.match(unsupportedPayload.error, /配方|recipe|JSON|格式|支持|file/i);

  console.log("Tool recipe transfer API smoke passed: exported definition-only multi-step JSON, imported it into local storage, and rejected invalid or unsupported input.");
} finally {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await rm(storageDirectory, { recursive: true, force: true });
}
