import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const evidenceDirectory = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "mcp-current-ci-recovery-"));
const evidencePath = path.join(evidenceDirectory, "evidence.json");
const invocation = {
  command: "npm run tool:call -- --server examples/tool_call/server.json --tool add --args '{\"a\":2,\"b\":3}'",
  stdout: "",
  stderr: "",
  exitCode: null,
  signal: null,
  launchError: null,
};
let passed = false;

try {
  await runToolCall(invocation);
  assert.equal(invocation.exitCode, 0, `正式命令应成功连接本地 MCP 服务并调用工具：${invocation.stderr}`);
  assert.match(invocation.stdout, /已发现工具：add/);
  assert.match(invocation.stdout, /\n5\n/);
  assert.match(invocation.stdout, /"result": 5/);
  assert.equal(invocation.stderr, "", "成功连接和调用不应输出标准错误");
  passed = true;
} finally {
  await mkdir(evidenceDirectory, { recursive: true });
  await writeFile(evidencePath, `${JSON.stringify({
    status: passed ? "completed" : "failed",
    service: "examples/tool_call/server.mjs (stdio, started by the formal CLI from server.json)",
    invocation,
  }, null, 2)}\n`);
  console.log(`MCP 当前 CI 恢复证据：${evidencePath}`);
  console.log(`${invocation.command} -> exit ${invocation.exitCode ?? "未退出"}${invocation.signal ? ` (${invocation.signal})` : ""}`);
}

console.log("MCP 调用恢复冒烟通过：安装后正式命令已连接本地真实服务，add(2, 3) 返回 5。");

function runToolCall(result) {
  return new Promise((resolveInvocation, rejectInvocation) => {
    const child = spawn("npm", [
      "run",
      "tool:call",
      "--",
      "--server",
      "examples/tool_call/server.json",
      "--tool",
      "add",
      "--args",
      '{"a":2,"b":3}',
    ], {
      cwd: projectRoot,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.setEncoding("utf8").on("data", (chunk) => { result.stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { result.stderr += chunk; });
    child.once("error", (error) => {
      result.launchError = error.stack || error.message;
      result.stderr += `${result.launchError}\n`;
    });
    child.once("close", (exitCode, signal) => {
      result.exitCode = exitCode;
      result.signal = signal;
      resolveInvocation();
    });
  });
}
