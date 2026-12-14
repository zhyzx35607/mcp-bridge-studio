import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/connection-playground-server.mjs");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
const temporaryDirectory = await mkdtemp(join(tmpdir(), "mcp-connection-health-"));
const availabilityPath = join(temporaryDirectory, "server-enabled");
const pidPath = join(temporaryDirectory, "server.pid");
const wrapperPath = join(temporaryDirectory, "example-server.mjs");
let app;
let serverPid;
let summaryLines;

try {
  await writeFile(availabilityPath, "enabled\n");
  await writeFile(wrapperPath, [
    'import { access, writeFile } from "node:fs/promises";',
    "try {",
    `  await access(${JSON.stringify(availabilityPath)});`,
    "} catch {",
    '  process.stderr.write("Connection health smoke fixture is stopped.\\n");',
    "  process.exit(1);",
    "}",
    `await writeFile(${JSON.stringify(pidPath)}, String(process.pid));`,
    `await import(${JSON.stringify(pathToFileURL(exampleServer).href)});`,
    "",
  ].join("\n"));

  app = await startApp();
  const profile = {
    id: "connection-health-smoke",
    name: "连接健康冒烟示例",
    transport: "stdio",
    command: process.execPath,
    args: [wrapperPath],
    cwd: temporaryDirectory,
  };
  const saved = await request(app.baseUrl, "/api/connections", { connection: profile });
  assertHealth(saved.connection, "disconnected");
  assert.equal(saved.connection.lastAttemptAt, undefined, "a new profile has no connection attempt");
  assert.equal(saved.connection.lastConnectedAt, undefined, "a new profile has no successful connection");
  assertStateHealth(await request(app.baseUrl, "/api/playground/state"), saved.connection);

  const connected = await request(app.baseUrl, `/api/connections/${profile.id}/connect`, {});
  const firstHealth = connectionFrom(connected.state, profile.id);
  assertHealth(firstHealth, "connected");
  assertTimestamp(firstHealth.lastAttemptAt, "the first connection attempt");
  assertTimestamp(firstHealth.lastConnectedAt, "the first successful connection");
  assert.ok(Date.parse(firstHealth.lastConnectedAt) >= Date.parse(firstHealth.lastAttemptAt));
  serverPid = Number(await readFile(pidPath, "utf8"));
  assert.ok(Number.isInteger(serverPid) && serverPid > 0, "the real example server records its process ID");
  const firstGreeting = await discoverAndGreet(app.baseUrl, firstHealth, "首次连接");

  await rm(availabilityPath);
  await stopServer(serverPid);
  serverPid = undefined;
  const stopped = await waitForStatus(app.baseUrl, profile.id, "error");
  assertHealth(stopped, "error");
  assert.ok(stopped.lastError?.trim(), "stopping the real server records its failure reason");
  assert.equal(stopped.lastConnectedAt, firstHealth.lastConnectedAt, "a stopped server retains the last successful connection time");
  const stoppedState = await request(app.baseUrl, "/api/playground/state");
  assertStateHealth(stoppedState, stopped);
  assert.equal(stoppedState.connected, false, "the closed server is removed from the active session");
  assert.equal(stoppedState.tools.length, 0, "the closed server no longer advertises tools");
  const stoppedSessions = await request(app.baseUrl, "/api/playground/sessions");
  assert.ok(!stoppedSessions.sessions.some(({ id }) => id === profile.id), "the closed server is removed from the session list");

  const failedResponse = await fetch(`${app.baseUrl}/api/connections/${profile.id}/connect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const failed = await failedResponse.json();
  assert.equal(failedResponse.status, 502, "reconnecting while the example is unavailable fails");
  assert.ok(failed.error?.trim(), "the failed reconnect returns a readable error");
  const failedHealth = connectionFrom(failed.state, profile.id);
  assertHealth(failedHealth, "error");
  assert.ok(failedHealth.lastError?.trim(), "the failed reconnect persists a failure reason");
  assertTimestamp(failedHealth.lastAttemptAt, "the failed reconnect attempt");
  assert.ok(Date.parse(failedHealth.lastAttemptAt) >= Date.parse(firstHealth.lastAttemptAt));
  assert.equal(failedHealth.lastConnectedAt, firstHealth.lastConnectedAt, "a failed reconnect preserves the last success");

  await stopApp(app.child);
  app = await startApp();
  const afterRestart = connectionFrom(await request(app.baseUrl, "/api/connections"), profile.id);
  assertHealth(afterRestart, "error");
  assert.equal(afterRestart.lastError, failedHealth.lastError, "the last failure survives an app restart");
  assert.equal(afterRestart.lastAttemptAt, failedHealth.lastAttemptAt, "the last attempt time survives an app restart");
  assert.equal(afterRestart.lastConnectedAt, firstHealth.lastConnectedAt, "the last success time survives an app restart");
  assert.deepEqual(afterRestart.args, profile.args, "the saved server settings survive an app restart");
  assertStateHealth(await request(app.baseUrl, "/api/playground/state"), afterRestart);

  await writeFile(availabilityPath, "enabled\n");
  const reconnected = await request(app.baseUrl, `/api/connections/${profile.id}/connect`, {});
  const recoveredHealth = connectionFrom(reconnected.state, profile.id);
  assertHealth(recoveredHealth, "connected");
  assert.equal(recoveredHealth.lastError, undefined, "successful reconnection clears the previous failure");
  assertTimestamp(recoveredHealth.lastAttemptAt, "the recovery attempt");
  assertTimestamp(recoveredHealth.lastConnectedAt, "the recovered connection");
  assert.ok(Date.parse(recoveredHealth.lastAttemptAt) >= Date.parse(failedHealth.lastAttemptAt));
  assert.ok(Date.parse(recoveredHealth.lastConnectedAt) >= Date.parse(recoveredHealth.lastAttemptAt));
  serverPid = Number(await readFile(pidPath, "utf8"));
  assert.ok(Number.isInteger(serverPid) && serverPid > 0, "the restored example server records its process ID");
  const recoveredGreeting = await discoverAndGreet(app.baseUrl, recoveredHealth, "恢复连接");

  await request(app.baseUrl, `/api/playground/disconnect/${profile.id}`, {});
  const disconnected = connectionFrom(await request(app.baseUrl, "/api/connections"), profile.id);
  assertHealth(disconnected, "disconnected");
  assert.equal(disconnected.lastError, undefined, "an intentional disconnect keeps the cleared failure state");
  assert.equal(disconnected.lastConnectedAt, recoveredHealth.lastConnectedAt, "an intentional disconnect retains the last successful connection time");
  assertStateHealth(await request(app.baseUrl, "/api/playground/state"), disconnected);
  await stopServer(serverPid);
  serverPid = undefined;

  summaryLines = [
    "连接健康冒烟通过，已保存并连接真实 MCP 示例、发现工具并调用 greet。",
    `首次工具输出 ${firstGreeting}`,
    `停止服务后记录失败原因 ${stopped.lastError}`,
    `离线重连失败且重启应用后保留原因 ${failedHealth.lastError}`,
    `恢复服务后重连成功，清除错误并再次发现、调用 greet，工具输出 ${recoveredGreeting}`,
    "主动断开后状态为未连接，最近成功时间已保留，临时服务与存储已清理。",
  ];
} finally {
  try {
    if (serverPid) await stopServer(serverPid);
  } finally {
    try {
      if (app) await stopApp(app.child);
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }
}

console.log(summaryLines.join("\n"));

function connectionFrom(payload, id) {
  const connection = payload.connections?.find((item) => item.id === id);
  assert.ok(connection, `the saved connection ${id} is present`);
  return connection;
}

function assertHealth(connection, status) {
  assert.equal(connection.status, status);
  const health = { status };
  for (const field of ["lastError", "lastAttemptAt", "lastConnectedAt"]) {
    if (connection[field] !== undefined) health[field] = connection[field];
  }
  assert.deepEqual(connection.health, health, "nested health agrees with the public connection fields");
}

function assertTimestamp(value, label) {
  assert.equal(typeof value, "string", `${label} includes a timestamp`);
  assert.ok(Number.isFinite(Date.parse(value)), `${label} uses a valid timestamp`);
  assert.equal(new Date(value).toISOString(), value, `${label} uses an ISO timestamp`);
}

function assertStateHealth(state, connection) {
  assert.deepEqual(state.connectionHealth, { [connection.id]: connection.health }, "the playground exposes health keyed by every saved profile ID");
}

async function discoverAndGreet(baseUrl, connection, name) {
  const state = await request(baseUrl, "/api/playground/state");
  assert.equal(state.connected, true, "the saved MCP server is connected");
  assert.equal(state.profileId, connection.id, "the playground identifies the saved profile");
  assertStateHealth(state, connection);
  assert.ok(state.tools.some((tool) => tool.name === "greet"), "greet is discovered from the real example server");
  const toolsPayload = await request(baseUrl, "/api/tools");
  const tools = Array.isArray(toolsPayload) ? toolsPayload : toolsPayload.tools;
  assert.ok(tools.some((tool) => tool.name === "greet"), "the workbench sees the discovered greet tool");
  const call = await request(baseUrl, "/api/playground/tools/greet/call", {
    arguments: { name, tone: "professional", excited: true },
  });
  const greeting = `Good day, ${name}!`;
  assert.equal(call.result.structuredContent.greeting, greeting, "greet executes on the live MCP server");
  return greeting;
}

async function waitForStatus(baseUrl, id, expected) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const connection = connectionFrom(await request(baseUrl, "/api/connections"), id);
    if (connection.status === expected) return connection;
    await delay(100);
  }
  throw new Error(`The saved connection did not change to ${expected} after the example server stopped`);
}

async function startApp() {
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts")], {
    cwd: temporaryDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  try {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`The app exited early:\n${output}`);
      try {
        const response = await fetch(`${baseUrl}/api/connections`);
        if (response.ok) return { child, baseUrl };
      } catch {
        // The HTTP listener is still starting.
      }
      await delay(200);
    }
    throw new Error(`The connection health app did not become ready:\n${output}`);
  } catch (error) {
    await stopApp(child);
    throw error;
  }
}

async function stopApp(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
  signalApp(child, "SIGTERM");
  await Promise.race([exited, delay(2000)]);
  if (child.exitCode === null && child.signalCode === null) {
    signalApp(child, "SIGKILL");
    await Promise.race([exited, delay(2000)]);
  }
}

function signalApp(child, signal) {
  if (process.platform === "win32") child.kill(signal);
  else if (child.pid !== undefined) {
    try { process.kill(-child.pid, signal); } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
}

async function stopServer(pid) {
  try { process.kill(pid, "SIGTERM"); } catch (error) {
    if (error.code === "ESRCH") return;
    throw error;
  }
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try { process.kill(pid, 0); } catch (error) {
      if (error.code === "ESRCH") return;
      throw error;
    }
    if (attempt === 29) {
      try { process.kill(pid, "SIGKILL"); } catch (error) {
        if (error.code === "ESRCH") return;
        throw error;
      }
    }
    await delay(100);
  }
  throw new Error(`The example server process ${pid} did not exit after termination`);
}

async function request(baseUrl, route, body) {
  const response = await fetch(`${baseUrl}${route}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${route} returned HTTP ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  assert.ok(address && typeof address !== "string", "a local smoke-test port is available");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
