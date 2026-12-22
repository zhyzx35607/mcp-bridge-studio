import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const result = spawnSync(process.execPath, [
  "bin/mcp-bridge",
  "tool:call",
  "--server",
  "examples/tool_call/server.json",
  "--tool",
  "add",
  "--args",
  '{"a":2,"b":3}',
], {
  cwd: projectRoot,
  env: process.env,
  encoding: "utf8",
  timeout: 20_000,
});

if (result.error) throw result.error;
assert.equal(result.status, 0, `正式 MCP CLI 调用失败：${result.stderr}`);
assert.equal(result.stderr, "", "成功的 MCP 工具调用不应输出标准错误");
assert.match(result.stdout, /已发现工具：add/);
const textResult = result.stdout.match(/^工具返回：\r?\n([^\r\n]*)$/m);
assert.equal(textResult?.[1], "5", "真实 MCP 工具应返回文本结果 5");
const structuredResult = result.stdout.match(/^结构化结果：\r?\n([\s\S]*)$/m);
assert.ok(structuredResult, "真实 MCP 工具应返回结构化结果");
assert.deepEqual(JSON.parse(structuredResult[1]), { result: 5 }, "结构化结果应与真实加法调用一致");

console.log("正式入口 MCP 工具调用实际输出：");
console.log(result.stdout.trimEnd());
console.log("MCP 当前 CI 恢复冒烟检查通过：真实 stdio 服务返回文本 5 与结构化结果 {\"result\":5}。");
