import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ToolFormPresetStore } from "../src/tool_parameter_presets/store.ts";

const scratchDirectory = resolve(".tmp");
await mkdir(scratchDirectory, { recursive: true });
const storageDirectory = await mkdtemp(resolve(scratchDirectory, "tool-form-presets-store-"));
const legacyStorageDirectory = await mkdtemp(resolve(scratchDirectory, "tool-form-presets-legacy-"));

try {
  const store = new ToolFormPresetStore(storageDirectory);
  const [first, second] = await Promise.all([
    store.create({ serverId: "local", toolName: "search", name: "项目 A", arguments: { query: "A", limit: 5 } }),
    store.create({ serverId: "local", toolName: "search", name: "项目 B", arguments: { query: "B", limit: 10 } }),
  ]);

  const reloaded = new ToolFormPresetStore(storageDirectory);
  assert.deepEqual((await reloaded.list("local", "search")).map(({ name }) => name), ["项目 B", "项目 A"]);
  assert.deepEqual((await reloaded.list("local", "search"))[1].arguments, { query: "A", limit: 5 });
  const renamed = await reloaded.rename(first.id, "local", "search", "生产项目");
  assert.equal(renamed?.name, "生产项目");
  assert.equal(await reloaded.remove(second.id, "local", "search"), true);
  assert.equal(await reloaded.remove(second.id, "local", "search"), false);
  assert.deepEqual((await reloaded.list("local", "search")).map(({ name }) => name), ["生产项目"]);

  const schema = {
    type: "object",
    properties: {
      query: { type: "string" },
      apiKey: { type: "string" },
      options: {
        type: "object",
        properties: {
          privateContext: { type: "string", sensitive: true },
          privateNote: { type: "string", "x-sensitive": true },
          hiddenPrompt: { type: "string", "x-secret": true },
          passphrase: { type: "string", format: "password" },
          writeOnlyText: { type: "string", writeOnly: true },
          visible: { type: "string" },
        },
      },
      entries: {
        type: "array",
        items: {
          type: "object",
          properties: {
            accessToken: { type: "string" },
            value: { type: "string" },
          },
        },
      },
    },
  };
  const sanitizedPreset = await store.create({
    serverId: "local",
    toolName: "search",
    name: "脱敏参数",
    arguments: {
      query: "find this",
      apiKey: "remove by name",
      options: {
        privateContext: "remove by schema",
        privateNote: "remove by extension",
        hiddenPrompt: "remove by secret extension",
        passphrase: "remove by password format",
        writeOnlyText: "remove by writeOnly",
        visible: "keep",
      },
      entries: [{ accessToken: "remove in array", value: "keep in array" }],
    },
  }, schema);
  assert.deepEqual(sanitizedPreset.arguments, {
    query: "find this",
    options: { visible: "keep" },
    entries: [{ value: "keep in array" }],
  });
  assert.deepEqual((await new ToolFormPresetStore(storageDirectory).list("local", "search", schema))
    .find(({ id }) => id === sanitizedPreset.id)?.arguments, sanitizedPreset.arguments);

  const composedSchema = {
    type: "object",
    properties: {
      details: {
        allOf: [
          {
            type: "object",
            properties: { internalNotes: { $ref: "#/$defs/privateText" } },
          },
          {
            type: "object",
            properties: {
              hiddenVariant: {
                anyOf: [{ type: "string" }, { $ref: "#/$defs/privateText" }],
              },
              visible: { type: "string" },
            },
          },
        ],
      },
      records: { type: "array", items: { $ref: "#/$defs/record" } },
    },
    $defs: {
      privateText: { type: "string", writeOnly: true },
      record: {
        type: "object",
        properties: {
          metadata: { oneOf: [{ type: "string" }, { allOf: [{ type: "string", "x-sensitive": true }] }] },
          value: { type: "string" },
        },
      },
    },
  };
  assert.deepEqual(await store.create({
    serverId: "local",
    toolName: "search",
    name: "组合 schema",
    arguments: {
      details: { internalNotes: "remove through ref", hiddenVariant: "remove through anyOf", visible: "retain" },
      records: [{ metadata: "remove through oneOf", value: "retain" }],
    },
  }, composedSchema).then(({ arguments: argumentsValue }) => argumentsValue), {
    details: { visible: "retain" },
    records: [{ value: "retain" }],
  });

  const scopedStore = new ToolFormPresetStore(join(storageDirectory, "scoped"));
  const scopedSchema = {
    type: "object",
    properties: { privateContext: { type: "string", sensitive: true } },
  };
  await scopedStore.create({
    serverId: "alpha",
    toolName: "run",
    name: "alpha one",
    arguments: { privateContext: "remove from alpha", visible: "keep" },
  });
  await scopedStore.create({
    serverId: "alpha",
    toolName: "run",
    name: "alpha two",
    arguments: { privateContext: "remove from alpha too", visible: "keep" },
  });
  await scopedStore.create({
    serverId: "beta",
    toolName: "run",
    name: "beta",
    arguments: { privateContext: "keep for beta" },
  });
  await scopedStore.create({
    serverId: "alpha",
    toolName: "other",
    name: "other tool",
    arguments: { privateContext: "keep for other tool" },
  });
  const resolvedPairs = [];
  const allPresets = await scopedStore.listAll(async (serverId, toolName) => {
    resolvedPairs.push([serverId, toolName]);
    if (serverId === "alpha" && toolName === "run") return scopedSchema;
    if (serverId === "beta" && toolName === "run") return { type: "object", $ref: "https://example.invalid/schema" };
    return undefined;
  });
  assert.deepEqual(resolvedPairs, [["alpha", "other"], ["beta", "run"], ["alpha", "run"]]);
  assert.deepEqual(allPresets.find(({ name }) => name === "alpha one")?.arguments, { visible: "keep" });
  assert.deepEqual(allPresets.find(({ name }) => name === "beta")?.arguments, {});
  assert.deepEqual(allPresets.find(({ name }) => name === "other tool")?.arguments, {});
  const scopedFile = join(storageDirectory, "scoped", "tool-form-presets.json");
  const persistedScopedPresets = JSON.parse(await readFile(scopedFile, "utf8"));
  assert.deepEqual(persistedScopedPresets.find(({ name }) => name === "beta")?.arguments, { privateContext: "keep for beta" });
  assert.deepEqual(persistedScopedPresets.find(({ name }) => name === "other tool")?.arguments, { privateContext: "keep for other tool" });
  const persistedBeforeUnavailableRead = await readFile(scopedFile, "utf8");
  assert.ok((await scopedStore.listAll()).every(({ arguments: args }) => Object.keys(args).length === 0));
  assert.equal(await readFile(scopedFile, "utf8"), persistedBeforeUnavailableRead);

  const legacyPreset = {
    id: "legacy-preset",
    serverId: "legacy-server",
    toolName: "legacy-tool",
    name: "legacy",
    arguments: {
      apiKey: "remove by key name",
      privateContext: "remove by current schema",
      visible: "retain",
    },
    createdAt: "2025-01-01T00:00:00.000Z",
    updatedAt: "2025-01-01T00:00:00.000Z",
  };
  const legacyFile = join(legacyStorageDirectory, "tool-form-presets.json");
  await writeFile(legacyFile, `${JSON.stringify([legacyPreset], null, 2)}\n`);
  const legacySchema = {
    type: "object",
    properties: { privateContext: { type: "string", writeOnly: true } },
  };
  const legacyStore = new ToolFormPresetStore(legacyStorageDirectory);
  assert.deepEqual((await legacyStore.list("legacy-server", "legacy-tool", legacySchema))[0]?.arguments, { visible: "retain" });
  assert.deepEqual(JSON.parse(await readFile(legacyFile, "utf8"))[0].arguments, { visible: "retain" });
  assert.deepEqual((await new ToolFormPresetStore(legacyStorageDirectory).list("legacy-server", "legacy-tool", legacySchema))[0]?.arguments, { visible: "retain" });
} finally {
  await rm(storageDirectory, { recursive: true, force: true });
  await rm(legacyStorageDirectory, { recursive: true, force: true });
}

console.log("工具参数预设持久化测试通过。");
