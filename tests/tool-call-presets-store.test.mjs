import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import {
  resolveToolCallPresetArguments,
  ToolCallPresetStore,
} from "../src/tool_call_presets/store.ts";

const scratchDirectory = resolve(".tmp");
await mkdir(scratchDirectory, { recursive: true });
const storageDirectory = await mkdtemp(resolve(scratchDirectory, "tool-call-presets-"));

try {
  const store = new ToolCallPresetStore(storageDirectory);
  const saved = await store.create({
    serverId: "connection-1",
    toolName: "search_documents",
    name: "检索日报",
    arguments: { query: "{{keyword}}", filters: { limit: "{{limit}}" }, note: "关注：{{keyword}}" },
    variables: [
      { name: "keyword", label: "检索词", required: true },
      { name: "limit", label: "数量", required: true, defaultValue: 5 },
    ],
    connectionProfile: { command: "never-save-this" },
  });

  assert.deepEqual(resolveToolCallPresetArguments(saved, { keyword: "库存", limit: 12 }), {
    query: "库存", filters: { limit: 12 }, note: "关注：库存",
  });
  assert.throws(() => resolveToolCallPresetArguments(saved, {}), /请填写变量/);

  const copied = await store.duplicate(saved.id, "检索周报");
  assert.ok(copied);
  assert.notEqual(copied.id, saved.id);
  assert.equal(copied.name, "检索周报");
  assert.deepEqual(copied.arguments, saved.arguments);
  assert.deepEqual(copied.variables, saved.variables);
  assert.equal(copied.lastRun, undefined);
  assert.equal((await store.update(copied.id, { name: "检索月报" }))?.name, "检索月报");
  const updated = await store.update(copied.id, {
    arguments: { query: "{{term}}", filters: { limit: "{{limit}}" } },
  });
  assert.deepEqual(updated?.variables.map(({ name }) => name), ["limit", "term"]);
  assert.deepEqual(resolveToolCallPresetArguments(updated, { term: "交付", limit: 3 }), {
    query: "交付", filters: { limit: 3 },
  });
  await store.recordRun(saved.id, {
    historyCallId: "history-123", status: "success", executedAt: "2026-12-11T00:00:00.000Z",
  });

  const reloaded = new ToolCallPresetStore(storageDirectory);
  const persisted = await reloaded.get(saved.id);
  assert.equal(persisted?.lastRun?.historyCallId, "history-123");
  assert.equal("connectionProfile" in (persisted ?? {}), false);
  const data = await readFile(resolve(storageDirectory, "tool-call-presets.json"), "utf8");
  assert.equal(data.includes("never-save-this"), false);
  assert.equal(await reloaded.remove(copied.id), true);
  assert.equal(await reloaded.get(copied.id), undefined);
  assert.equal(await reloaded.remove(copied.id), false);
} finally {
  await rm(storageDirectory, { recursive: true, force: true });
}

console.log("工具调用模板存储与变量解析测试通过。");
