import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const evidenceDirectory = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "mcp-tool-call-smoke-"));
const evidencePath = path.join(evidenceDirectory, "evidence.json");
const invocations = [];
let passed = false;

try {
  const help = { command: "", stdout: "", stderr: "", exitCode: null, signal: null, launchError: null };
  invocations.push(help);
  await runToolCall(help, ["--help"]);
  assert.equal(help.exitCode, 0, `正式 CLI 帮助应成功退出：${help.stderr}`);
  assert.match(help.stdout, /命令行调用 MCP 工具/);
  assert.match(help.stdout, /--server-name/);

  const success = { command: "", stdout: "", stderr: "", exitCode: null, signal: null, launchError: null };
  invocations.push(success);
  await runToolCall(success, ["--server", "examples/tool_call/server.json", "--tool", "add", "--args", '{"a":2,"b":3}']);
  assert.equal(success.exitCode, 0, `正式 CLI 应成功退出：${success.stderr}`);
  assert.match(success.stdout, /已发现工具：add/);
  assert.match(success.stdout, /\n5\n/);
  assert.match(success.stdout, /"result": 5/);
  assert.equal(success.stderr, "", "成功调用不应输出标准错误");

  const rejected = { command: "", stdout: "", stderr: "", exitCode: null, signal: null, launchError: null };
  invocations.push(rejected);
  await runToolCall(rejected, ["--server", "examples/tool_call/server.json", "--tool", "add", "--args", '{"a":"2","b":3}']);
  assert.equal(rejected.exitCode, 1, "工具返回 isError 时正式 CLI 应以非零状态退出");
  assert.match(rejected.stdout, /参数 a 和 b 必须是数字/);
  assert.match(rejected.stderr, /工具调用失败：服务器报告工具执行失败/);
  passed = true;
} finally {
  await writeFile(evidencePath, `${JSON.stringify({
    status: passed ? "completed" : "failed",
    entrypoint: "bin/mcp-bridge",
    service: "examples/tool_call/server.mjs (stdio, started by the CLI from server.json)",
    invocations,
  }, null, 2)}\n`);
  console.log(`工具调用冒烟证据：${evidencePath}`);
  for (const invocation of invocations) {
    console.log(`${invocation.command} -> exit ${invocation.exitCode ?? "未退出"}${invocation.signal ? ` (${invocation.signal})` : ""}`);
  }
}

console.log("工具调用冒烟检查通过：CLI 已通过真实 MCP stdio 服务发现并调用 add，且验证工具错误的中文提示和非零退出码。");

function runToolCall(invocation, arguments_) {
  invocation.command = `npm run tool:call -- ${arguments_.map(quoteShellArgument).join(" ")}`;
  return new Promise((resolveInvocation, rejectInvocation) => {
    let child;
    try {
      child = spawn("npm", ["run", "tool:call", "--", ...arguments_], {
        cwd: projectRoot,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      invocation.launchError = error.stack || error.message;
      invocation.stderr += `${invocation.launchError}\n`;
      rejectInvocation(error);
      return;
    }
    child.stdout.setEncoding("utf8").on("data", (chunk) => { invocation.stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { invocation.stderr += chunk; });
    child.once("error", (error) => {
      invocation.launchError = error.stack || error.message;
      invocation.stderr += `${invocation.launchError}\n`;
    });
    child.once("close", (exitCode, signal) => {
      invocation.exitCode = exitCode;
      invocation.signal = signal;
      resolveInvocation();
    });
  });
}

function quoteShellArgument(argument) {
  return `'${argument.replaceAll("'", "'\\''")}'`;
}
