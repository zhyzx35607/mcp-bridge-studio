import assert from "node:assert/strict";
import express from "express";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createToolRecipesRouter } from "../src/tool_recipes/router.ts";
import { RecipeStore } from "../src/tool_recipes/store.ts";

const temporaryRoot = process.env.TMPDIR || os.tmpdir();
const missionDirectory = await mkdtemp(path.join(temporaryRoot, "mcp-bridge-studio-tool-recipes-api-"));
const storageDirectory = path.join(missionDirectory, "store");
await mkdir(storageDirectory);

let connected = true;
let invokeTool = async () => ({ content: [{ type: "text", text: "unexpected call" }] });
const calls = [];
const recipientCalls = [];
const history = [];
const client = {
  listTools: async () => ({ tools: [{ name: "echo" }] }),
  callTool: async (input) => {
    calls.push(input);
    return invokeTool(input);
  },
};
const recipientClient = {
  listTools: async () => ({ tools: [{ name: "echo" }] }),
  callTool: async (input) => {
    recipientCalls.push(input);
    return { content: [{ type: "text", text: "recipient connection" }] };
  },
};
let activeConnection = { id: "source-server", name: "Source server" };
let activeClient = client;

const app = express();
app.use(express.json());
app.use("/api/recipes", createToolRecipesRouter(
  storageDirectory,
  (connection) => {
    if (!connected) return undefined;
    if (connection?.id === "source-server") return client;
    if (connection?.id === "recipient-server") return recipientClient;
    return activeClient;
  },
  () => activeConnection,
  undefined,
  async (call) => history.push(call),
));

const server = app.listen(0, "127.0.0.1");
await new Promise((resolve, reject) => {
  server.once("listening", resolve);
  server.once("error", reject);
});
const address = server.address();
assert.ok(address && typeof address === "object");
const baseUrl = `http://127.0.0.1:${address.port}/api/recipes`;

async function request(pathname, method, body) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { response, payload: await response.json() };
}

try {
  const created = await request("/", "POST", {
    recipe: {
      name: "Echo input",
      tool: "echo",
      argumentTemplate: { message: { $variable: "message" } },
      variables: [{ name: "message", exampleValue: "example" }],
    },
  });
  assert.equal(created.response.status, 201);
  const recipeId = created.payload.recipe.id;
  assert.deepEqual(created.payload.recipe.connection, activeConnection);

  const successfulRun = await request(`/${recipeId}/replay`, "POST", { inputs: { message: "first run" } });
  assert.equal(successfulRun.response.status, 200);
  assert.equal(successfulRun.payload.success, true);
  assert.equal(successfulRun.payload.recipe.lastRun.status, "success");
  assert.deepEqual(successfulRun.payload.recipe.lastRun.inputs, { message: "first run" });

  const exportResponse = await fetch(`${baseUrl}/${recipeId}/export`);
  assert.equal(exportResponse.status, 200);
  const exportedRecipe = await exportResponse.json();
  assert.equal(exportedRecipe.name, "Echo input");
  assert.equal(Object.hasOwn(exportedRecipe, "connection"), false, "an export omits the source connection reference");
  assert.equal(Object.hasOwn(exportedRecipe, "lastRun"), false, "an export omits potentially sensitive run data");

  const imported = await request("/import", "POST", {
    recipe: {
      ...exportedRecipe,
      connection: { id: "obsolete-source", name: "Unavailable source" },
      lastRun: successfulRun.payload.recipe.lastRun,
    },
  });
  assert.equal(imported.response.status, 201);
  assert.notEqual(imported.payload.recipe.id, recipeId, "an ID collision generates a new recipe ID");
  assert.equal(Object.hasOwn(imported.payload.recipe, "connection"), false, "import drops stale source connection references");
  assert.equal(Object.hasOwn(imported.payload.recipe, "lastRun"), false, "import drops shared run details");

  activeConnection = { id: "recipient-server", name: "Recipient server" };
  activeClient = recipientClient;
  const importedRun = await request(`/${imported.payload.recipe.id}/replay`, "POST", { inputs: { message: "shared" } });
  assert.equal(importedRun.response.status, 200);
  assert.equal(importedRun.payload.success, true);
  assert.deepEqual(recipientCalls, [{ name: "echo", arguments: { message: "shared" } }], "an imported recipe replays against the recipient's active connection");

  activeConnection = { id: "source-server", name: "Source server" };
  activeClient = client;

  const toolErrorResult = {
    content: [{ type: "text", text: "The fixture rejected this input." }],
    structuredContent: { reason: "rejected" },
    isError: true,
  };
  invokeTool = async () => toolErrorResult;
  const returnedError = await request(`/${recipeId}/replay`, "POST", { inputs: { message: "invalid" } });
  assert.equal(returnedError.response.status, 200);
  assert.equal(returnedError.payload.success, false);
  assert.ok(returnedError.payload.message);
  assert.deepEqual(returnedError.payload.result, toolErrorResult, "the API keeps the MCP error result available to callers");
  assert.equal(returnedError.payload.recipe.lastRun.status, "failed");
  assert.ok(returnedError.payload.recipe.lastRun.error);
  assert.deepEqual(returnedError.payload.recipe.lastRun.inputs, { message: "invalid" });
  assert.deepEqual(returnedError.payload.recipe.lastRun.result, toolErrorResult, "the saved failed run retains the actual MCP result");
  assert.equal(history.at(-1)?.error, returnedError.payload.recipe.lastRun.error);
  assert.deepEqual(history.at(-1)?.result, toolErrorResult);

  invokeTool = async () => { throw new Error("fixture transport failed"); };
  const thrownError = await request(`/${recipeId}/replay`, "POST", { inputs: { message: "retry" } });
  assert.equal(thrownError.response.status, 502);
  assert.equal(thrownError.payload.success, false);
  assert.match(thrownError.payload.error, /fixture transport failed/);
  assert.ok(thrownError.payload.message);
  assert.deepEqual(thrownError.payload.request.params.arguments, { message: "retry" });
  const persistedThrownRun = await new RecipeStore(storageDirectory).get(recipeId);
  assert.equal(persistedThrownRun?.lastRun?.status, "failed");
  assert.match(persistedThrownRun?.lastRun?.error ?? "", /fixture transport failed/);
  assert.deepEqual(persistedThrownRun?.lastRun?.arguments, { message: "retry" });
  assert.deepEqual(persistedThrownRun?.lastRun?.inputs, { message: "retry" });
  assert.deepEqual(persistedThrownRun?.lastRun?.request, thrownError.payload.request);
  assert.equal(Object.hasOwn(persistedThrownRun?.lastRun ?? {}, "result"), false, "a thrown call does not fabricate a tool result");
  assert.match(history.at(-1)?.error ?? "", /fixture transport failed/);
  assert.equal(Object.hasOwn(history.at(-1) ?? {}, "result"), false);

  connected = false;
  const disconnected = await request(`/${recipeId}/replay`, "POST", { inputs: { message: "offline" } });
  assert.equal(disconnected.response.status, 409);
  assert.equal(disconnected.payload.success, false);
  assert.ok(disconnected.payload.message);
  assert.ok(disconnected.payload.error);
  assert.deepEqual(disconnected.payload.request.params.arguments, { message: "offline" });
  const persistedDisconnectedRun = await new RecipeStore(storageDirectory).get(recipeId);
  assert.equal(persistedDisconnectedRun?.lastRun?.status, "failed");
  assert.ok(persistedDisconnectedRun?.lastRun?.error);
  assert.deepEqual(persistedDisconnectedRun?.lastRun?.arguments, { message: "offline" });
  assert.deepEqual(persistedDisconnectedRun?.lastRun?.inputs, { message: "offline" });
  assert.deepEqual(persistedDisconnectedRun?.lastRun?.request, disconnected.payload.request);
  assert.equal(Object.hasOwn(persistedDisconnectedRun?.lastRun ?? {}, "result"), false);
  assert.ok(history.at(-1)?.error);
  assert.deepEqual(history.at(-1)?.arguments, { message: "offline" });
  assert.equal(calls.length, 3, "a disconnected replay is persisted without invoking the client");

  console.log("Tool recipe replay API failure checks passed.");
} finally {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await rm(missionDirectory, { recursive: true, force: true });
}
