import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RecipeStore, resolveRecipeArguments } from "../src/tool_recipes/store.ts";

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scratchRoot = path.join(workspace, ".tmp");
await mkdir(scratchRoot, { recursive: true });
const storageDirectory = await mkdtemp(path.join(scratchRoot, "tool-recipes-store-"));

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
  assert.throws(() => resolveRecipeArguments(recipe, { missing: "value" }), /Unknown recipe input/);

  const executedAt = new Date().toISOString();
  const updated = await store.recordRun(recipe.id, {
    executedAt,
    arguments: { query: "weather", options: { limit: 5, exact: true } },
    request: { method: "tools/call", params: { name: "search" } },
    result: { content: [{ type: "text", text: "Rain tomorrow" }] },
  });
  assert.equal(updated?.lastRun?.executedAt, executedAt);

  const restored = new RecipeStore(storageDirectory);
  const stored = await restored.get(recipe.id);
  assert.equal(stored?.connection?.id, "profile-1");
  assert.deepEqual(stored?.lastRun?.result, { content: [{ type: "text", text: "Rain tomorrow" }] });

  const imported = await restored.import(stored);
  assert.notEqual(imported.id, stored?.id);
  assert.equal((await restored.list()).length, 2);
  console.log("Tool recipe store and request binding checks passed.");
} finally {
  await rm(storageDirectory, { recursive: true, force: true });
}
