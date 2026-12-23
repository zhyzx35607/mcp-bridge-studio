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
const activeChildren = new Set();
const cliTimeoutMs = 15_000;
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
  assertSuccessful(listed, "资源列表命令");
  for (const resource of resources) {
    assert.ok(
      listed.stdout.includes(`  ${resource.name}  ${resource.uri}  类型：${resource.mimeType}`),
      `列表应包含精确 URI 和 MIME 类型：${resource.uri}`,
    );
  }

  const guide = await runCli(["resource:read", resources[0].uri]);
  invocations.push(guide);
  assertSuccessful(guide, "阅读指南命令");
  assert.equal(guide.stdout, resources[0].text, "阅读指南应按原始文本返回中文正文");

  const checklist = await runCli(["resource:read", resources[1].uri]);
  invocations.push(checklist);
  assertSuccessful(checklist, "出发清单命令");
  assert.equal(checklist.stdout, resources[1].text, "出发清单应按原始文本返回中文正文");

  const saved = await runCli(["resource:read", resources[0].uri, "--output", outputPath]);
  invocations.push(saved);
  assertSuccessful(saved, "带 --output 的读取命令");
  assert.equal(saved.stdout, resources[0].text, "带 --output 的读取命令仍应在终端输出原始正文");
  assert.match(saved.stderr, /已保存资源文本/);
  assert.equal(await readFile(savedFilePath, "utf8"), resources[0].text, "--output 文件应逐字保存原始正文");

  const missing = await runCli(["resource:read", "example://resource-read/missing"]);
  invocations.push(missing);
  assert.equal(missing.timedOut, false, "读取不存在的资源不应超时");
  assert.notEqual(missing.exitCode, 0, "读取不存在的资源应以非零状态退出");
  assert.match(missing.stderr, /找不到资源|未找到资源|资源不存在/);
  assert.equal(missing.stdout, "", "读取不存在的资源不应输出正文");

  console.log("资源读取冒烟检查通过：真实 MCP 服务资源列表、中文正文、--output 文件及不存在 URI 错误均符合预期。");
} finally {
  await Promise.all([...activeChildren].map(stopChild));
  console.log("资源读取 CLI 命令日志：");
  for (const invocation of invocations) {
    console.log(`$ ${invocation.command}`);
    console.log(`exit: ${invocation.timedOut ? `超时（${invocation.timeoutMs} ms）` : invocation.exitCode ?? `signal ${invocation.signal ?? "unknown"}`}`);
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
      detached: process.platform !== "win32",
    });
    activeChildren.add(child);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let spawnError;
    let forceKillTimer;
    const timeout = setTimeout(() => {
      timedOut = true;
      signalChild(child, "SIGTERM");
      forceKillTimer = setTimeout(() => signalChild(child, "SIGKILL"), 2_000);
    }, cliTimeoutMs);
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", (error) => { spawnError = error; });
    child.once("close", (exitCode, signal) => {
      clearTimeout(timeout);
      clearTimeout(forceKillTimer);
      activeChildren.delete(child);
      if (spawnError) {
        rejectInvocation(spawnError);
      } else {
        resolveInvocation({ command, stdout, stderr, exitCode, signal, timedOut, timeoutMs: cliTimeoutMs });
      }
    });
  });
}

function assertSuccessful(invocation, label) {
  assert.equal(invocation.timedOut, false, `${label}应在 ${cliTimeoutMs} ms 内完成：${invocation.stderr}`);
  assert.equal(invocation.exitCode, 0, `${label}应成功：${invocation.stderr}`);
}

function signalChild(child, signal) {
  if (child.pid === undefined) return;
  try {
    if (process.platform === "win32") child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {}
  }
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise((resolveClose) => child.once("close", resolveClose));
  signalChild(child, "SIGTERM");
  const forceKillTimer = setTimeout(() => signalChild(child, "SIGKILL"), 2_000);
  await closed;
  clearTimeout(forceKillTimer);
  activeChildren.delete(child);
}

function quoteShellArgument(argument) {
  return `'${argument.replaceAll("'", "'\\''")}'`;
}

function brief(text) {
  const normalized = text.replaceAll(/\s+/g, " ").trim();
  if (!normalized) return "(空)";
  return normalized.length > 240 ? `${normalized.slice(0, 237)}...` : normalized;
}
