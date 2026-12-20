import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appEntry = resolve(projectRoot, "src/server.ts");
const exampleServer = resolve(projectRoot, "examples/connection-playground-server.mjs");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
const workDirectory = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "mcp-ci-recovery-"));
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const headSha = await gitHeadSha();

let app;
let appOutput = "";
let profileId;
let failure;

console.log(`MCP CI 恢复冒烟开始：${headSha}`);

try {
  app = spawn(process.execPath, ["--import", tsxLoader, appEntry], {
    cwd: workDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  app.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  app.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  await waitForApp();

  const profile = {
    id: "mcp-ci-recovery",
    name: "本地连接游乐场示例",
    transport: "stdio",
    command: process.execPath,
    args: [exampleServer],
    cwd: projectRoot,
  };
  const connected = await request("/api/playground/connect", { profile });
  assert.equal(connected.state?.connected, true, "正式桥接入口未建立本地 MCP 连接");
  profileId = connected.state?.profileId;
  assert.equal(profileId, profile.id, "正式桥接入口返回的连接编号不正确");

  const state = await request("/api/playground/state");
  const tools = Array.isArray(state.tools) ? state.tools : [];
  const greet = tools.find((tool) => tool?.name === "greet");
  assert.ok(greet, "正式桥接入口未发现 greet 工具");
  assert.ok(greet.inputSchema?.properties?.name, "发现的 greet 工具缺少 name 参数结构");
  console.log(`真实发现工具：${greet.name}`);
  if (process.env.MCP_CI_RECOVERY_INJECT_FAILURE === "after-discovery") {
    throw new Error("注入故障：工具发现后验证失败清理");
  }

  const call = await request("/api/playground/tools/greet/call", {
    arguments: { name: "Ada", tone: "professional", excited: true },
  });
  assert.equal(call.result?.isError, undefined, "真实 MCP 工具调用返回错误结果");
  assert.equal(call.result?.structuredContent?.greeting, "Good day, Ada!", "真实 MCP 工具调用结果不符合预期");
  assert.ok(Number.isFinite(call.durationMs), "真实 MCP 工具调用缺少耗时");
  console.log(`真实调用输出：${JSON.stringify(call.result?.structuredContent)}`);
} catch (error) {
  failure = error;
  const message = error instanceof Error ? error.message : String(error);
  console.error(`MCP CI 恢复冒烟失败：${message}`);
  if (appOutput) console.error(`桥接进程输出：\n${appOutput}`);
} finally {
  if (app && profileId) {
    await request(`/api/playground/disconnect/${encodeURIComponent(profileId)}`, {}).catch((error) => {
      if (!failure) {
        failure = error;
        console.error(`MCP 连接清理失败：${error instanceof Error ? error.message : String(error)}`);
      }
    });
  }
  try {
    await stopProcess(app);
  } finally {
    await rm(workDirectory, { recursive: true, force: true });
  }
}

if (failure) process.exitCode = 1;
else console.log(`MCP CI 恢复冒烟通过：${headSha}`);

async function request(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    signal: AbortSignal.timeout(10_000),
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`${path} 返回 HTTP ${response.status}：${JSON.stringify(payload)}`);
  }
  return payload;
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (app.exitCode !== null || app.signalCode !== null) {
      throw new Error(`桥接进程提前退出：${appOutput}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
    } catch { }
    await delay(200);
  }
  throw new Error(`桥接进程在 60 秒内未就绪：${appOutput}`);
}

async function stopProcess(child) {
  if (!child) return;
  signalProcessTree(child, "SIGTERM");
  await waitForProcessExit(child, 2_000);
  signalProcessTree(child, "SIGKILL");
  if (!await waitForProcessExit(child, 1_000)) {
    throw new Error(`桥接进程未能退出：PID ${child.pid}`);
  }
  console.log(`桥接进程已清理：PID ${child.pid}，退出码 ${child.exitCode ?? "无"}，信号 ${child.signalCode ?? "无"}`);
}

async function waitForProcessExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise((resolveExit) => {
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    function finish(exited) {
      clearTimeout(timer);
      child.off("exit", onExit);
      resolveExit(exited);
    }
    child.once("exit", onExit);
  });
}

function signalProcessTree(child, signal) {
  if (process.platform === "win32") {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (child.pid !== undefined) {
    try { process.kill(-child.pid, signal); } catch { }
  }
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("无法选择本地冒烟端口");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}

async function gitHeadSha() {
  return new Promise((resolveSha, reject) => {
    execFile("git", ["rev-parse", "HEAD"], { cwd: projectRoot, encoding: "utf8" }, (error, stdout) => {
      if (error) reject(error);
      else resolveSha(stdout.trim());
    });
  });
}
