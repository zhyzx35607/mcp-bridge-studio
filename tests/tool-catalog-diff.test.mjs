import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import path from "node:path";
import { compareToolCatalogs } from "../src/tool_catalog_diff/diff.ts";
import { ToolCatalogSnapshotStore } from "../src/tool_catalog_diff/store.ts";

const before = [
  {
    name: "lookup",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: { obsolete: { type: "boolean" }, query: { type: "string" }, limit: { type: "integer" } },
    },
  },
  { name: "old_tool", inputSchema: { type: "object", properties: {} } },
];
const after = [
  { name: "new_tool", inputSchema: { type: "object", properties: {} } },
  {
    name: "lookup",
    inputSchema: {
      type: "object",
      required: ["query", "limit"],
      properties: { limit: { type: "number" }, query: { type: "string" }, replacement: { type: "string" } },
    },
  },
];

const diff = compareToolCatalogs(before, after);
assert.deepEqual(diff.addedTools.map(({ name }) => name), ["new_tool"]);
assert.deepEqual(diff.removedTools.map(({ name }) => name), ["old_tool"]);
assert.deepEqual(diff.parameterChanges, [
  { toolName: "lookup", name: "limit", kind: "changed", before: { type: "integer", required: false }, after: { type: "number", required: true }, changedFields: ["required", "type"] },
  { toolName: "lookup", name: "obsolete", kind: "removed", before: { type: "boolean", required: false } },
  { toolName: "lookup", name: "replacement", kind: "added", after: { type: "string", required: false } },
]);

const reordered = compareToolCatalogs(
  [{ name: "lookup", inputSchema: { type: "object", required: ["a"], properties: { a: { type: "string" }, b: { type: "integer" } } } }],
  [{ name: "lookup", inputSchema: { type: "object", required: ["a"], properties: { b: { type: "integer" }, a: { type: "string" } } } }],
);
assert.deepEqual(reordered, { addedTools: [], removedTools: [], parameterChanges: [], toolDescriptionChanges: [] });

const nullableTypeChange = compareToolCatalogs(
  [{ name: "lookup", inputSchema: { properties: { value: { type: ["string", "null"] } } } }],
  [{ name: "lookup", inputSchema: { properties: { value: { type: "string" } } } }],
);
assert.deepEqual(nullableTypeChange.parameterChanges, [
  {
    toolName: "lookup",
    name: "value",
    kind: "changed",
    before: { type: "null | string", required: false },
    after: { type: "string", required: false },
    changedFields: ["type"],
  },
]);

const scratchDirectory = path.resolve(".tmp");
await mkdir(scratchDirectory, { recursive: true });
const directory = await mkdtemp(path.join(scratchDirectory, "tool-catalog-diff-test-"));
try {
  const store = new ToolCatalogSnapshotStore(directory);
  const saved = await store.save("server-1", "测试服务器", before);
  assert.equal(saved.tools.length, 2);
  assert.equal((await store.get(saved.id))?.serverName, "测试服务器");
  await store.save("server-1", "测试服务器", after);
  assert.equal((await store.list()).length, 2);
  assert.equal((await store.list("server-1")).length, 2);
  assert.deepEqual((await store.list("other-server")).length, 0);
  assert.deepEqual((await store.get(saved.id))?.tools.map(({ name }) => name), ["lookup", "old_tool"]);
} finally {
  await rm(directory, { recursive: true, force: true });
  await rmdir(scratchDirectory).catch(() => {});
}
