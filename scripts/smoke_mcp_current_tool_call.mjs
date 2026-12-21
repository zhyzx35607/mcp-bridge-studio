import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/live-tool-runner-server.mjs");
const server = spawn(process.execPath, [exampleServer], {
  cwd: projectRoot,
  env: { ...process.env, HOST: "127.0.0.1", PORT: "0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverOutput = "";
server.stdout.setEncoding("utf8").on("data", (chunk) => { serverOutput += chunk; });
server.stderr.setEncoding("utf8").on("data", (chunk) => { serverOutput += chunk; });

const client = new Client({ name: "mcp-current-tool-call-smoke", version: "1.0.0" });

try {
  const endpoint = await waitForEndpoint(server);
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoint)));

  const { tools } = await client.listTools();
  const echo = tools.find((tool) => tool.name === "echo");
  assert.ok(echo, "本地 MCP 服务应发现 echo 工具");
  assert.deepEqual(echo.inputSchema.required, ["text"], "echo 应要求 text 参数");

  const arguments_ = { text: "正式 MCP 客户端调用验证：你好，MCP！" };
  const result = await client.callTool({ name: "echo", arguments: arguments_ });
  assert.notEqual(result.isError, true, "echo 工具调用应成功");
  assert.deepEqual(result.structuredContent, { echoed: arguments_.text }, "结构化结果应与实际调用参数一致");
  assert.ok(
    result.content.some((item) => item.type === "text" && item.text === arguments_.text),
    "文本结果应原样返回实际调用参数",
  );
} finally {
  await client.close().catch(() => {});
  await stopServer(server);
}

assert.equal(server.exitCode, null, "示例服务应由本检查主动停止，而不是异常退出");
assert.equal(server.signalCode, "SIGTERM", "示例服务应以 SIGTERM 正常结束");
console.log("MCP 当前工具调用冒烟检查通过：官方 SDK 已发现 echo、核对真实参数与返回结果，并确认本地服务进程按预期退出。");

async function waitForEndpoint(child) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const match = serverOutput.match(/Live tool runner MCP example: (http:\/\/127\.0\.0\.1:\d+\/mcp)/);
    if (match) return match[1];
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`本地 MCP 示例服务启动失败：\n${serverOutput}`);
    }
    await delay(100);
  }
  throw new Error(`等待本地 MCP 示例服务就绪超时：\n${serverOutput}`);
}

async function stopServer(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const exited = await Promise.race([
    new Promise((resolveExit) => child.once("exit", resolveExit)),
    delay(3_000).then(() => false),
  ]);
  if (exited === false && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await Promise.race([
      new Promise((resolveExit) => child.once("exit", resolveExit)),
      delay(1_000),
    ]);
  }
}
