import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { mountToolFormPresets } from "../src/tool_parameter_presets/router.ts";
import { ToolFormPresetStore } from "../src/tool_parameter_presets/store.ts";

const scratchDirectory = resolve(".tmp");
await mkdir(scratchDirectory, { recursive: true });
const storageDirectory = await mkdtemp(resolve(scratchDirectory, "tool-form-presets-router-"));

try {
  const handlers = new Map();
  const app = {
    get(path, handler) { handlers.set(`GET ${path}`, handler); },
    post(path, handler) { handlers.set(`POST ${path}`, handler); },
    patch(path, handler) { handlers.set(`PATCH ${path}`, handler); },
    delete(path, handler) { handlers.set(`DELETE ${path}`, handler); },
  };
  const inputSchema = {
    type: "object",
    properties: {
      privateContext: { type: "string", writeOnly: true },
      visible: { type: "string" },
    },
  };
  let resolvedSchema = inputSchema;
  mountToolFormPresets(app, storageDirectory, async () => resolvedSchema);

  async function call(method, path, request) {
    const response = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.payload = payload; return this; },
    };
    await handlers.get(`${method} ${path}`)(request, response);
    return response;
  }

  const created = await call("POST", "/api/tool-form-presets", {
    body: {
      serverId: "local",
      toolName: "search",
      name: "safe preset",
      arguments: { privateContext: "remove by schema", visible: "retain" },
    },
  });
  assert.equal(created.statusCode, 201);
  assert.deepEqual(created.payload.preset.arguments, { visible: "retain" });

  resolvedSchema = undefined;
  const rejectedRead = await call("GET", "/api/tool-form-presets", {
    query: { serverId: "local", toolName: "search" },
  });
  assert.equal(rejectedRead.statusCode, 200);
  assert.deepEqual(rejectedRead.payload.presets, [{ id: created.payload.preset.id, name: "safe preset" }]);

  const unavailableOverview = await call("GET", "/api/tool-form-presets", { query: {} });
  assert.equal(unavailableOverview.statusCode, 200);
  assert.deepEqual(unavailableOverview.payload.presets[0].arguments, {});

  const rejectedCreate = await call("POST", "/api/tool-form-presets", {
    body: {
      serverId: "local",
      toolName: "search",
      name: "unsafe preset",
      arguments: { privateContext: "cannot validate", visible: "retain" },
    },
  });
  assert.equal(rejectedCreate.statusCode, 400);

  resolvedSchema = { type: "object", $ref: "https://example.invalid/sensitive-fields" };
  const rejectedUnresolvedReferenceRead = await call("GET", "/api/tool-form-presets", {
    query: { serverId: "local", toolName: "search" },
  });
  assert.equal(rejectedUnresolvedReferenceRead.statusCode, 503);
  assert.equal(Object.hasOwn(rejectedUnresolvedReferenceRead.payload, "presets"), false);

  const rejectedUnresolvedReference = await call("POST", "/api/tool-form-presets", {
    body: {
      serverId: "local",
      toolName: "search",
      name: "unresolved schema ref",
      arguments: { privateContext: "cannot inspect", visible: "retain" },
    },
  });
  assert.equal(rejectedUnresolvedReference.statusCode, 400);

  resolvedSchema = undefined;
  const rejectedRename = await call("PATCH", "/api/tool-form-presets/:id", {
    params: { id: created.payload.preset.id },
    body: { serverId: "local", toolName: "search", name: "renamed" },
  });
  assert.equal(rejectedRename.statusCode, 400);
  assert.equal((await new ToolFormPresetStore(storageDirectory).list("local", "search"))[0].name, "safe preset");
  const storedPresets = await new ToolFormPresetStore(storageDirectory).listAll();
  assert.equal(storedPresets.length, 1);
  assert.deepEqual(storedPresets[0].arguments, {});
} finally {
  await rm(storageDirectory, { recursive: true, force: true });
}

console.log("工具参数预设路由 schema 边界测试通过。");
