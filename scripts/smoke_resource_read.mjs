import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = path.join(projectRoot, "examples/resource_read/server.mjs");
const cliPath = path.join(projectRoot, "bin/mcp-bridge");
const workDirectory = await mkdtemp(path.join(tmpdir(), "mcp-resource-read-smoke-"));
const profileDirectory = path.join(workDirectory, ".tmp");
const outputPath = "guide.md";
const savedFilePath = path.join(workDirectory, outputPath);
const invocations = [];
const resources = [
  {
    name: "阅读指南",
    uri: "example://resource-read/guide",
    mimeType: "text/markdown",
    text: "# 阅读指南\n\n这是第一份中文资源。连接 MCP 服务器后，可以先列出资源，再通过 URI 读取这篇简短指南。\n",
  },
  {
    name: "出发清单",
    uri: "example://resource-read/checklist",
    mimeType: "text/plain",
    text: "出发前检查：\n1. 带好钥匙。\n2. 关好门窗。\n3. 记得携带水杯。\n",
  },
];

try {
  await runBuild();
  await mkdir(profileDirectory, { recursive: true });
  await writeFile(path.join(profileDirectory, "connection-playground-profiles.json"), `${JSON.stringify({
    profiles: [{
      id: "resource-read-smoke",
      name: "资源读取冒烟",
      transport: "stdio",
      command: process.execPath,
      args: [serverPath],
      cwd: projectRoot,
    }],
    lastProfileId: "resource-read-smoke",
  }, null, 2)}\n`);

  const listed = await runCli(["resource:list"]);
  invocations.push(listed);
  const guide = await runCli(["resource:read", resources[0].uri]);
  invocations.push(guide);
  const checklist = await runCli(["resource:read", resources[1].uri]);
  invocations.push(checklist);
  const saved = await runCli(["resource:read", resources[0].uri, "--output", outputPath]);
  invocations.push(saved);
  const missing = await runCli(["resource:read", "example://resource-read/missing"]);
  invocations.push(missing);

  assert.equal(listed.exitCode, 0, `资源列表命令应成功：${listed.stderr}`);
  for (const resource of resources) {
    assert.ok(
      listed.stdout.includes(`  ${resource.name}  ${resource.uri}  类型：${resource.mimeType}`),
      `列表应包含精确 URI 和 MIME 类型：${resource.uri}`,
    );
  }
  assert.equal(guide.exitCode, 0, `阅读指南命令应成功：${guide.stderr}`);
  assert.equal(guide.stdout, resources[0].text, "阅读指南应按原始文本返回中文正文");
  assert.equal(checklist.exitCode, 0, `出发清单命令应成功：${checklist.stderr}`);
  assert.equal(checklist.stdout, resources[1].text, "出发清单应按原始文本返回中文正文");
  assert.equal(saved.exitCode, 0, `带 --output 的读取命令应成功：${saved.stderr}`);
  assert.equal(saved.stdout, resources[0].text, "带 --output 的读取命令仍应在终端输出原始正文");
  assert.match(saved.stderr, /已保存资源文本/);
  assert.equal(await readFile(savedFilePath, "utf8"), resources[0].text, "--output 文件应逐字保存原始正文");
  assert.notEqual(missing.exitCode, 0, "读取不存在的资源应以非零状态退出");
  assert.match(missing.stderr, /找不到资源|未找到资源|资源不存在/);
  assert.equal(missing.stdout, "", "读取不存在的资源不应输出正文");

  console.log("资源读取冒烟检查通过：真实 MCP 服务资源列表、中文正文、--output 文件及不存在 URI 错误均符合预期。");
} finally {
  console.log("资源读取 CLI 命令日志：");
  for (const invocation of invocations) {
    console.log(`$ ${invocation.command}`);
    console.log(`exit: ${invocation.exitCode ?? `signal ${invocation.signal ?? "unknown"}`}`);
    console.log(`stdout: ${brief(invocation.stdout)}`);
    console.log(`stderr: ${brief(invocation.stderr)}`);
  }
  await rm(workDirectory, { recursive: true, force: true });
}

async function runBuild() {
  await new Promise((resolveBuild, rejectBuild) => {
    const child = spawn("npm", ["run", "build"], {
      cwd: projectRoot,
      env: process.env,
      stdio: "inherit",
    });
    child.once("error", rejectBuild);
    child.once("close", (exitCode, signal) => {
      if (exitCode === 0) resolveBuild();
      else rejectBuild(new Error(`构建失败：${signal ? `signal ${signal}` : `exit ${exitCode}`}`));
    });
  });
}

function runCli(arguments_) {
  const commandArguments = [cliPath, ...arguments_];
  const command = `node ${commandArguments.map(quoteShellArgument).join(" ")}`;
  return new Promise((resolveInvocation, rejectInvocation) => {
    const child = spawn(process.execPath, commandArguments, {
      cwd: workDirectory,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", rejectInvocation);
    child.once("close", (exitCode, signal) => {
      resolveInvocation({ command, stdout, stderr, exitCode, signal });
    });
  });
}

function quoteShellArgument(argument) {
  return `'${argument.replaceAll("'", "'\\''")}'`;
}

function brief(text) {
  const normalized = text.replaceAll(/\s+/g, " ").trim();
  if (!normalized) return "(空)";
  return normalized.length > 240 ? `${normalized.slice(0, 237)}...` : normalized;
}
