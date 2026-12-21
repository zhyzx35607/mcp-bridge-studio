import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cliEntry = resolve(projectRoot, "bin/mcp-bridge");
const connectionId = "saved-tool-calls-smoke-connection";
const presetName = "中文问候配方";
const toolName = "echo";
const otherToolName = "echo_other";
const missingToolName = "missing_tool";
const missingToolPresetName = "缺失工具预设";
const missingConnectionPresetName = "缺失连接预设";
const connectionSecret = "saved-tool-calls-secret-sentinel";
const workDirectory = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "mcp-saved-tool-calls-smoke-"));
const fixturePath = join(workDirectory, "fixture.mjs");
const callLogPath = join(workDirectory, "tool-calls.jsonl");
const profilePath = join(workDirectory, ".tmp/connection-playground-profiles.json");
const presetPath = join(workDirectory, ".tmp/tool-call-presets.json");
const resultPath = join(projectRoot, ".tmp/smoke-saved-tool-calls-result.json");

const originalArguments = {
  query: "请总结本地 MCP 示例",
  page: 1,
  options: { includeDetails: true, language: "简体中文" },
};
const updatedArguments = {
  query: "请比较第一次与第二次工具调用",
  page: 2,
  options: { includeDetails: false, language: "简体中文" },
};
const overrideArguments = {
  query: "本次临时查询：检查工具结果",
  page: 3,
  options: { includeDetails: true, language: "简体中文" },
};
const otherToolArguments = { query: "同名配方的另一个工具", page: 8 };

try {
  await writeFile(fixturePath, createFixtureSource(), "utf8");
  await mkdir(join(workDirectory, ".tmp"), { recursive: true });
  await writeFile(profilePath, JSON.stringify({
    profiles: [{
      id: connectionId,
      name: "Saved tool calls smoke fixture",
      transport: "stdio",
      command: process.execPath,
      args: [fixturePath],
      env: { MCP_FIXTURE_CALL_LOG: callLogPath, MCP_FIXTURE_API_TOKEN: connectionSecret },
      cwd: workDirectory,
    }],
    lastProfileId: connectionId,
  }, null, 2), "utf8");

  const firstSave = await runCli([
    "tool-calls", "save", presetName,
    "--tool", otherToolName,
    "--args", JSON.stringify(otherToolArguments),
    "--connection", connectionId,
  ]);
  assert.match(firstSave.stderr, /调用参数可能包含敏感内容；保存前请检查参数/u, "saving warns users to review potentially sensitive arguments");
  assert.match(firstSave.stderr, /连接密钥不会复制到调用预设中/u, "saving explains that connection secrets are not copied");
  await runCli([
    "tool-calls", "save", presetName,
    "--tool", toolName,
    "--args", JSON.stringify(originalArguments),
    "--connection", connectionId,
  ]);
  assert.deepEqual(await readCallLog(), [], "saving a tool call does not invoke the MCP tool");
  const savedData = await readFile(presetPath, "utf8");
  const savedPresets = JSON.parse(savedData);
  assert.equal(savedData.includes(callLogPath), false, "the saved preset does not copy connection environment values");
  assert.equal(savedData.includes(fixturePath), false, "the saved preset references the connection rather than copying its command");
  assert.equal(savedData.includes(connectionSecret), false, "the saved preset does not copy connection secrets");
  assert.ok(savedPresets.every((preset) => preset.serverId === connectionId), "saved presets reference the selected connection ID");
  assert.ok(savedPresets.every((preset) => !["transport", "command", "args", "cwd", "env", "url", "headers"].some((key) => Object.hasOwn(preset, key))), "saved presets do not copy connection configuration");

  const firstList = await runCli(["tool-calls", "list", "--connection", connectionId]);
  assert.ok(firstList.stdout.includes(presetName), "list shows the saved tool call");
  assert.ok(firstList.stdout.includes(toolName), "list shows the saved tool name");
  assert.ok(firstList.stdout.includes(otherToolName), "same-name presets for different tools remain separate");
  assert.equal(countOccurrences(firstList.stdout, presetName), 2, "the same name may be saved for two different tools");
  assert.deepEqual(await readCallLog(), [], "listing tool calls does not invoke the MCP tool");

  await runCli([
    "tool-calls", "save", presetName,
    "--tool", toolName,
    "--args", JSON.stringify(updatedArguments),
    "--connection", connectionId,
  ]);
  const updatedList = await runCli(["tool-calls", "list", "--connection", connectionId, "--tool", toolName]);
  assert.equal(countOccurrences(updatedList.stdout, presetName), 1, "saving the same name, connection, and tool updates one preset");
  assert.deepEqual(await readCallLog(), [], "updating a saved tool call does not invoke the MCP tool");

  const savedRun = await runCli(["tool-calls", "run", presetName, "--connection", connectionId, "--tool", toolName]);
  assertOutputContainsArguments(savedRun.stdout, updatedArguments, "running in a new CLI process uses updated saved arguments");
  assert.deepEqual(await readCallLog(), [updatedArguments], "the MCP fixture receives the saved arguments");

  const otherToolRun = await runCli(["tool-calls", "run", presetName, "--connection", connectionId, "--tool", otherToolName]);
  assertOutputContainsArguments(otherToolRun.stdout, otherToolArguments, "a different tool with the same preset name retains its arguments");
  assert.deepEqual(await readCallLog(), [updatedArguments, otherToolArguments], "the MCP fixture records the selected tool arguments");

  const overrideRun = await runCli([
    "tool-calls", "run", presetName,
    "--connection", connectionId,
    "--tool", toolName,
    "--args", JSON.stringify(overrideArguments),
  ]);
  assertOutputContainsArguments(overrideRun.stdout, overrideArguments, "--args overrides arguments for this run");
  assert.deepEqual(await readCallLog(), [updatedArguments, otherToolArguments, overrideArguments], "the fixture receives one-time override arguments");

  const replayRun = await runCli(["tool-calls", "run", presetName, "--connection", connectionId, "--tool", toolName]);
  assertOutputContainsArguments(replayRun.stdout, updatedArguments, "a later CLI process still uses the saved arguments");
  assert.deepEqual(await readCallLog(), [updatedArguments, otherToolArguments, overrideArguments, updatedArguments], "the one-time override does not change the saved preset");

  await runCli(["tool-calls", "delete", presetName, "--connection", connectionId, "--tool", toolName]);
  const finalList = await runCli(["tool-calls", "list", "--connection", connectionId]);
  assert.ok(finalList.stdout.includes(presetName), "deleting one tool's preset retains a same-name preset for another tool");
  assert.ok(finalList.stdout.includes(otherToolName), "the other tool's preset remains after deleting the selected tool's preset");
  const callsBeforeMissingRun = await readCallLog();
  const missingRun = await runCli(["tool-calls", "run", presetName, "--connection", connectionId, "--tool", toolName], { expectSuccess: false });
  assert.notEqual(missingRun.code, 0, "running a deleted tool call fails");
  assert.deepEqual(await readCallLog(), callsBeforeMissingRun, "running a deleted tool call does not invoke the MCP tool");

  await runCli([
    "tool-calls", "save", missingToolPresetName,
    "--tool", missingToolName,
    "--args", JSON.stringify({ query: "缺失工具测试" }),
    "--connection", connectionId,
  ]);
  const missingToolRun = await runCli([
    "tool-calls", "run", missingToolPresetName,
    "--connection", connectionId,
  ], { expectSuccess: false });
  assert.match(missingToolRun.stderr, /当前没有工具「missing_tool」/u, "a missing tool reports an actionable Chinese message");
  assert.deepEqual(await readCallLog(), callsBeforeMissingRun, "a missing tool is never called");

  await runCli([
    "tool-calls", "save", missingConnectionPresetName,
    "--tool", toolName,
    "--args", JSON.stringify({ query: "缺失连接测试" }),
    "--connection", connectionId,
  ]);
  await writeFile(profilePath, JSON.stringify({ profiles: [], lastProfileId: connectionId }), "utf8");
  const missingConnectionRun = await runCli([
    "tool-calls", "run", missingConnectionPresetName,
  ], { expectSuccess: false });
  assert.match(missingConnectionRun.stderr, /未找到连接/u, "a missing connection reports an actionable Chinese message");
  assert.deepEqual(await readCallLog(), callsBeforeMissingRun, "a missing connection does not invoke a tool");

  const serviceCalls = await readCallLog();
  const observedOutput = {
    save: sanitizeCliOutput(firstSave.stdout),
    saveWarning: sanitizeCliOutput(firstSave.stderr),
    list: sanitizeCliOutput(firstList.stdout),
    replay: sanitizeCliOutput(replayRun.stdout),
    missingToolError: sanitizeCliOutput(missingToolRun.stderr),
    missingConnectionError: sanitizeCliOutput(missingConnectionRun.stderr),
  };
  const resultArtifact = {
    verification: "本地 MCP 工具调用预设端到端实跑",
    entryPoint: "bin/mcp-bridge",
    processIsolation: "每条 CLI 命令均由独立 Node.js 子进程执行",
    assertions: {
      saveAndListDoNotCallTools: true,
      savedConnectionSecretsAreNotCopied: true,
      saveWarnsAboutSensitiveArguments: true,
      presetsOnlyReferenceConnectionIds: true,
      restartReplaysSavedArguments: true,
      oneTimeArgumentsDoNotOverwriteSavedArguments: true,
      deletingPreventsExecution: true,
      missingToolShowsActionableMessage: true,
      missingConnectionShowsActionableMessage: true,
    },
    observedOutput,
    replayedResult: JSON.parse(replayRun.stdout),
    serviceCalls,
  };
  const serializedArtifact = JSON.stringify(resultArtifact);
  assert.equal(serializedArtifact.includes(connectionSecret), false, "the result artifact does not expose the fixture connection secret");
  assert.equal(serializedArtifact.includes(workDirectory), false, "the result artifact does not expose its temporary workspace path");
  await mkdir(join(projectRoot, ".tmp"), { recursive: true });
  await writeFile(resultPath, `${JSON.stringify(resultArtifact, null, 2)}\n`, "utf8");

  console.log("本地 MCP 实跑通过：保存和列出均未调用工具；不同工具的同名配方互不覆盖；新进程按已保存参数返回结果；临时参数只影响本次调用；删除后无法执行；缺失连接和工具均给出中文提示。\n");
  console.log("正式入口与独立进程：bin/mcp-bridge；每条命令均启动独立 Node.js 子进程。");
  console.log(`保存输出：\n${observedOutput.save.trim()}`);
  console.log(`保存前提示：\n${observedOutput.saveWarning.trim()}`);
  console.log(`列出输出：\n${observedOutput.list.trim()}`);
  console.log(`重新运行的终端结果：\n${replayRun.stdout.trim()}\n`);
  console.log(`缺失工具错误：\n${observedOutput.missingToolError.trim()}`);
  console.log(`缺失连接错误：\n${observedOutput.missingConnectionError.trim()}`);
  console.log(`本地服务记录（与各次结果中的 received 参数一致）：\n${JSON.stringify(serviceCalls, null, 2)}`);
  console.log("结果文件：.tmp/smoke-saved-tool-calls-result.json");
} finally {
  await rm(workDirectory, { recursive: true, force: true });
}

async function runCli(arguments_, { expectSuccess = true } = {}) {
  const child = spawn(process.execPath, [cliEntry, ...arguments_], {
    cwd: workDirectory,
    env: { ...process.env, MCP_FIXTURE_CALL_LOG: callLogPath },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });

  const outcome = await new Promise((resolveOutcome, rejectOutcome) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      rejectOutcome(new Error(`CLI command timed out: ${arguments_.join(" ")}`));
    }, 15_000);
    child.once("error", (error) => {
      clearTimeout(timeout);
      rejectOutcome(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timeout);
      resolveOutcome({ code: code ?? (signal ? 1 : 0), signal });
    });
  });
  const result = { ...outcome, stdout, stderr };
  const combinedOutput = `${stdout}${stderr}`;
  if (expectSuccess) {
    assert.equal(result.code, 0, `CLI command succeeded (${arguments_.join(" ")}):\n${combinedOutput}`);
  } else {
    assert.notEqual(result.code, 0, `CLI command failed as expected (${arguments_.join(" ")})`);
  }
  return result;
}

async function readCallLog() {
  let contents;
  try {
    contents = await readFile(callLogPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return contents.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function assertOutputContainsArguments(output, expected, description) {
  let decoded;
  try {
    decoded = JSON.parse(output.trim());
  } catch {
    decoded = undefined;
  }
  if (decoded !== undefined && containsReceivedArguments(decoded, expected)) return;
  assert.ok(output.includes(JSON.stringify(expected)), description);
}

function containsReceivedArguments(value, expected) {
  if (Array.isArray(value)) return value.some((entry) => containsReceivedArguments(entry, expected));
  if (typeof value !== "object" || value === null) return false;
  if (Object.hasOwn(value, "received") && JSON.stringify(value.received) === JSON.stringify(expected)) return true;
  return Object.values(value).some((entry) => containsReceivedArguments(entry, expected));
}

function countOccurrences(value, needle) {
  return value.split(needle).length - 1;
}

function sanitizeCliOutput(output) {
  return output.replaceAll(workDirectory, "<临时工作目录>");
}

function createFixtureSource() {
  const serverUrl = import.meta.resolve("@modelcontextprotocol/sdk/server/index.js");
  const transportUrl = import.meta.resolve("@modelcontextprotocol/sdk/server/stdio.js");
  const typesUrl = import.meta.resolve("@modelcontextprotocol/sdk/types.js");
  return `import { appendFileSync } from "node:fs";
import { Server } from ${JSON.stringify(serverUrl)};
import { StdioServerTransport } from ${JSON.stringify(transportUrl)};
import { CallToolRequestSchema, ListToolsRequestSchema } from ${JSON.stringify(typesUrl)};

const server = new Server({ name: "saved-tool-calls-smoke-fixture", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [${JSON.stringify(toolName)}, ${JSON.stringify(otherToolName)}].map((name) => ({
    name,
    description: "Returns and records the received arguments.",
    inputSchema: { type: "object", additionalProperties: true },
  })),
}));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const received = params.arguments ?? {};
  appendFileSync(process.env.MCP_FIXTURE_CALL_LOG, JSON.stringify(received) + "\\n");
  return { content: [{ type: "text", text: JSON.stringify(received) }], structuredContent: { received } };
});
await server.connect(new StdioServerTransport());
`;
}

