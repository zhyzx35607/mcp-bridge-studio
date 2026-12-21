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

const client = new Client({ name: "mcp-tool-catalog-recovery-smoke", version: "1.0.0" });
const discoveredTools = [];
let errorEvidence;
let callEvidence;

try {
  const endpoint = await waitForEndpoint(server);
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoint)));

  let cursor;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined);
    discoveredTools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);

  assert.deepEqual(discoveredTools.map((tool) => tool.name), ["echo", "intentional_error"], "应通过 MCP 工具目录发现所有分页工具");
  const echo = discoveredTools.find((tool) => tool.name === "echo");
  assert.ok(echo, "MCP 工具目录应包含 echo");
  assert.deepEqual(echo.inputSchema.required, ["text"], "echo 应要求 text 参数");

  const errorResult = await client.callTool({ name: "intentional_error", arguments: {} });
  assert.equal(errorResult.isError, true, "示例错误工具应返回真实 MCP 工具错误");
  const errorText = errorResult.content.find((item) => item.type === "text")?.text;
  assert.equal(errorText, "这是示例服务器有意返回的工具错误。", "客户端应收到服务端返回的工具错误详情");
  errorEvidence = { isError: errorResult.isError, text: errorText };

  const arguments_ = { text: "目录恢复后，正式 MCP 客户端调用成功。" };
  const result = await client.callTool({ name: "echo", arguments: arguments_ });
  assert.notEqual(result.isError, true, "错误工具调用后仍应能成功调用 echo");
  assert.deepEqual(result.structuredContent, { echoed: arguments_.text }, "服务端回显的结构化结果应与调用参数一致");
  const textResult = result.content.find((item) => item.type === "text");
  assert.equal(textResult?.text, arguments_.text, "服务端回显的文本结果应与调用参数一致");
  callEvidence = {
    arguments: { name: "echo", arguments: arguments_ },
    serverEcho: result.structuredContent,
    clientResult: { isError: result.isError ?? false, text: textResult.text },
  };
} finally {
  await client.close().catch(() => {});
  await stopServer(server);
}

assert.equal(server.exitCode, null, "示例服务应由本检查主动停止，而不是异常退出");
assert.equal(server.signalCode, "SIGTERM", "示例服务应以 SIGTERM 正常结束");
console.log(JSON.stringify({
  status: "passed",
  client: "@modelcontextprotocol/sdk Client",
  transport: "Streamable HTTP",
  serverProcess: "independent child process",
  tools: discoveredTools.map((tool) => tool.name),
  errorCall: errorEvidence,
  successfulCall: callEvidence,
  serverShutdown: server.signalCode,
}, null, 2));
console.log("MCP 工具目录恢复检查通过：独立服务连接、工具发现、错误后恢复调用和参数回显均已核对。");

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
