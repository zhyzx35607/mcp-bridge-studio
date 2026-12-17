import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { RecipeStore, resolveRecipeArguments, resolveRecipeInputs } from "../src/tool_recipes/store.ts";

const temporaryRoot = process.env.TMPDIR || os.tmpdir();
const missionDirectory = await mkdtemp(path.join(temporaryRoot, "mcp-bridge-studio-tool-recipes-store-"));
const storageDirectory = path.join(missionDirectory, "store");
await mkdir(storageDirectory);

try {
  const store = new RecipeStore(storageDirectory);
  const recipe = await store.create({
    name: "Search notes",
    tool: "search",
    connection: { id: "profile-1", name: "Local notes" },
    argumentTemplate: {
      query: { $variable: "searchTerm" },
      options: { limit: { $variable: "limit" }, exact: true },
    },
    variables: [
      { name: "searchTerm", exampleValue: "gardens" },
      { name: "limit", exampleValue: 3 },
    ],
  });

  assert.deepEqual(resolveRecipeArguments(recipe), {
    query: "gardens",
    options: { limit: 3, exact: true },
  });
  assert.deepEqual(resolveRecipeArguments(recipe, { searchTerm: "weather", limit: 5 }), {
    query: "weather",
    options: { limit: 5, exact: true },
  });
  assert.deepEqual(resolveRecipeInputs(recipe, { searchTerm: "weather" }), {
    searchTerm: "weather",
    limit: 3,
  }, "omitted inputs resolve to their example values for restoring the form");
  assert.throws(() => resolveRecipeArguments(recipe, { missing: "value" }), /Unknown recipe input/);

  const executedAt = new Date().toISOString();
  const updated = await store.recordRun(recipe.id, {
    executedAt,
    inputs: { searchTerm: "weather", limit: 5 },
    arguments: { query: "weather", options: { limit: 5, exact: true } },
    request: { method: "tools/call", params: { name: "search" } },
    result: { content: [{ type: "text", text: "Rain tomorrow" }] },
  });
  assert.equal(updated?.lastRun?.executedAt, executedAt);

  const restored = new RecipeStore(storageDirectory);
  const stored = await restored.get(recipe.id);
  assert.equal(stored?.connection?.id, "profile-1");
  assert.deepEqual(stored?.lastRun?.inputs, { searchTerm: "weather", limit: 5 });
  assert.deepEqual(stored?.lastRun?.result, { content: [{ type: "text", text: "Rain tomorrow" }] });

  const imported = await restored.import(stored);
  assert.notEqual(imported.id, stored?.id);
  assert.equal((await restored.list()).length, 2);
  console.log("Tool recipe store and request binding checks passed.");
} finally {
  await rm(missionDirectory, { recursive: true, force: true });
}
