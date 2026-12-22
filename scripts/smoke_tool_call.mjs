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
const setupCommands = [];
let status = "failed";

try {
  assert.equal(isPathWithin(projectRoot, evidenceDirectory), false, "打包产物和安装目录必须位于源码目录之外");

  const help = await runToolCall(["--help"]);
  invocations.push(recordInvocation(help, "源码 CLI 简体中文帮助", ["--help"], {
    exitCode: 0,
    stdoutContains: ["命令行调用 MCP 工具", "--server-name"],
    stderr: "empty",
  }));
  assert.equal(help.exitCode, 0, `正式 CLI 帮助应成功退出：${help.stderr}`);
  assert.match(help.stdout, /命令行调用 MCP 工具/);
  assert.match(help.stdout, /--server-name/);

  const successArguments = ["--server", "examples/tool_call/server.json", "--tool", "add", "--args", '{"a":2,"b":3}'];
  const success = await runToolCall(successArguments);
  invocations.push(recordInvocation(success, "源码 CLI 真实 MCP 成功调用", successArguments, {
    exitCode: 0,
    stdoutContains: ["已发现工具：add", "\n5\n", '"result": 5'],
    stderr: "empty",
  }));
  assert.equal(success.exitCode, 0, `正式 CLI 应成功退出：${success.stderr}`);
  assert.match(success.stdout, /已发现工具：add/);
  assert.match(success.stdout, /\n5\n/);
  assert.match(success.stdout, /"result": 5/);
  assert.equal(success.stderr, "", "成功调用不应输出标准错误");

  const rejectedArguments = ["--server", "examples/tool_call/server.json", "--tool", "add", "--args", '{"a":"2","b":3}'];
  const rejected = await runToolCall(rejectedArguments);
  invocations.push(recordInvocation(rejected, "源码 CLI 中文工具错误", rejectedArguments, {
    exitCode: 1,
    stdoutContains: ["参数 a 和 b 必须是数字"],
    stderrContains: ["工具调用失败：服务器报告工具执行失败"],
  }));
  assert.equal(rejected.exitCode, 1, "工具返回 isError 时正式 CLI 应以非零状态退出");
  assert.match(rejected.stdout, /参数 a 和 b 必须是数字/);
  assert.match(rejected.stderr, /工具调用失败：服务器报告工具执行失败/);

  const packed = await runCommand(
    npmCommand(),
    ["pack", "--pack-destination", evidenceDirectory],
    projectRoot,
    "npm pack --pack-destination <evidence-directory>",
  );
  setupCommands.push({ ...packed, expectedExitCode: 0, workingDirectory: "source root" });
  assert.equal(packed.exitCode, 0, `npm pack 应成功：${packed.stderr}`);
  const tarballName = packed.stdout.trim().split(/\r?\n/).at(-1);
  assert.ok(tarballName, "npm pack 应报告 tarball 文件名");
  const tarballPath = path.join(evidenceDirectory, tarballName);
  const installRoot = resolve(await mkdtemp(path.join(evidenceDirectory, "outside-source-install-")));
  assert.equal(isPathWithin(projectRoot, installRoot), false, "npm 安装目标必须位于源码目录之外");
  const installed = await runCommand(
    npmCommand(),
    ["install", "--prefix", installRoot, tarballPath, "--no-audit", "--no-fund"],
    installRoot,
    "npm install --prefix <outside-source-install-root> <packed-tarball> --no-audit --no-fund",
  );
  setupCommands.push({ ...installed, expectedExitCode: 0, workingDirectory: "outside-source-install-root" });
  assert.equal(installed.exitCode, 0, `打包产物应能在源码目录外安装：${installed.stderr}`);

  const installedPackageRoot = path.join(installRoot, "node_modules", "mcp-bridge-studio");
  const installedHelpArguments = ["--help"];
  const installedHelp = await runInstalledToolCall(installedPackageRoot, installedHelpArguments);
  invocations.push(recordInvocation(installedHelp, "安装包 CLI 简体中文帮助", installedHelpArguments, {
    exitCode: 0,
    stdoutContains: ["命令行调用 MCP 工具", "--server-name"],
    stderr: "empty",
    workingDirectory: "<outside-source-install-root>/node_modules/mcp-bridge-studio",
  }));
  assert.equal(installedHelp.exitCode, 0, `已安装 CLI 帮助应成功退出：${installedHelp.stderr}`);
  assert.match(installedHelp.stdout, /命令行调用 MCP 工具/);
  assert.match(installedHelp.stdout, /--server-name/);

  const installedSuccessArguments = [
    "--server", "examples/tool_call/server.json", "--tool", "add", "--args", '{"a":2,"b":3}',
  ];
  const installedSuccess = await runInstalledToolCall(installedPackageRoot, installedSuccessArguments);
  invocations.push(recordInvocation(installedSuccess, "源码目录外安装包的真实 MCP tool:call", installedSuccessArguments, {
    exitCode: 0,
    stdoutContains: ["已发现工具：add", "\n5\n", '"result": 5'],
    stderr: "empty",
    workingDirectory: "<outside-source-install-root>/node_modules/mcp-bridge-studio",
  }));
  assert.equal(installedSuccess.exitCode, 0, `已安装 CLI 应成功调用本地 MCP 服务：${installedSuccess.stderr}`);
  assert.match(installedSuccess.stdout, /已发现工具：add/);
  assert.match(installedSuccess.stdout, /\n5\n/);
  assert.match(installedSuccess.stdout, /"result": 5/);
  assert.equal(installedSuccess.stderr, "", "已安装 CLI 成功调用不应输出标准错误");

  const installedRejectedArguments = [
    "--server", "examples/tool_call/server.json", "--tool", "add", "--args", '{"a":"2","b":3}',
  ];
  const installedRejected = await runInstalledToolCall(installedPackageRoot, installedRejectedArguments);
  invocations.push(recordInvocation(installedRejected, "安装包 CLI 中文工具错误", installedRejectedArguments, {
    exitCode: 1,
    stdoutContains: ["参数 a 和 b 必须是数字"],
    stderrContains: ["工具调用失败：服务器报告工具执行失败"],
    workingDirectory: "<outside-source-install-root>/node_modules/mcp-bridge-studio",
  }));
  assert.equal(installedRejected.exitCode, 1, "已安装 CLI 对 MCP 工具错误应以非零状态退出");
  assert.match(installedRejected.stdout, /参数 a 和 b 必须是数字/);
  assert.match(installedRejected.stderr, /工具调用失败：服务器报告工具执行失败/);
  status = "completed";
} finally {
  await writeFile(evidencePath, `${JSON.stringify({
    status,
    entrypoint: "npm run tool:call (source), npm exec mcp-bridge tool:call (installed)",
    service: "examples/tool_call/server.mjs (stdio, started by the CLI from server.json)",
    installation: {
      outsideSourceTree: true,
      packageRoot: "<outside-source-install-root>/node_modules/mcp-bridge-studio",
    },
    setupCommands,
    invocations,
  }, null, 2)}\n`);
  console.log(`工具调用冒烟证据：${evidencePath}`);
  for (const invocation of invocations) {
    console.log(`${invocation.command} -> exit ${invocation.actual.exitCode}`);
  }
}

console.log("工具调用冒烟检查通过：CLI 已通过真实 MCP stdio 服务发现并调用 add，且验证工具错误的中文提示和非零退出码。");

function runToolCall(arguments_) {
  const command = `${npmCommand()} run tool:call -- ${arguments_.map(quoteShellArgument).join(" ")}`;
  return runCommand(npmCommand(), ["run", "tool:call", "--", ...arguments_], projectRoot, command);
}

function runInstalledToolCall(installedPackageRoot, arguments_) {
  const installRoot = resolve(installedPackageRoot, "..", "..");
  const command = `npm exec --prefix <outside-source-install-root> -- mcp-bridge tool:call ${arguments_.map(quoteShellArgument).join(" ")}`;
  return runCommand(
    npmCommand(),
    ["exec", "--prefix", installRoot, "--", "mcp-bridge", "tool:call", ...arguments_],
    installedPackageRoot,
    command,
  );
}

function recordInvocation(invocation, scenario, arguments_, expected) {
  return {
    scenario,
    command: invocation.command,
    arguments: arguments_,
    expected,
    actual: {
      exitCode: invocation.exitCode,
      stdout: invocation.stdout,
      stderr: invocation.stderr,
      signal: invocation.signal,
    },
  };
}

function isPathWithin(parentPath, childPath) {
  const relativePath = path.relative(resolve(parentPath), resolve(childPath));
  return relativePath === "" || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath));
}

function npmCommand() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

function runCommand(commandName, arguments_, cwd, displayCommand) {
  return new Promise((resolveInvocation, rejectInvocation) => {
    const child = spawn(commandName, arguments_, {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", rejectInvocation);
    child.once("close", (exitCode, signal) => {
      resolveInvocation({ command: displayCommand, stdout, stderr, exitCode, signal });
    });
  });
}

function quoteShellArgument(argument) {
  return `'${argument.replaceAll("'", "'\\''")}'`;
}
