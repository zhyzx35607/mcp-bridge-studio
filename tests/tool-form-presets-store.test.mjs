import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { ToolFormPresetStore } from "../src/tool_parameter_presets/store.ts";

const scratchDirectory = resolve(".tmp");
await mkdir(scratchDirectory, { recursive: true });
const storageDirectory = await mkdtemp(resolve(scratchDirectory, "tool-form-presets-store-"));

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
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 2));
  const updated = await reloaded.updateArguments(first.id, "local", "search", { query: "A revised", limit: 20 });
  assert.deepEqual(updated?.arguments, { query: "A revised", limit: 20 });
  assert.notEqual(updated?.updatedAt, renamed?.updatedAt);
  assert.deepEqual((await new ToolFormPresetStore(storageDirectory).list("local", "search"))[1].arguments, {
    query: "A revised",
    limit: 20,
  });
  assert.equal(await reloaded.updateArguments(first.id, "other", "search", { query: "ignored" }), undefined);
  await assert.rejects(
    reloaded.updateArguments(first.id, "local", "search", []),
    /预设参数必须是 JSON 对象/,
  );
  assert.equal(await reloaded.remove(second.id, "local", "search"), true);
  assert.equal(await reloaded.remove(second.id, "local", "search"), false);
  assert.deepEqual((await reloaded.list("local", "search")).map(({ name }) => name), ["生产项目"]);
} finally {
  await rm(storageDirectory, { recursive: true, force: true });
}

console.log("工具参数预设持久化测试通过。");
