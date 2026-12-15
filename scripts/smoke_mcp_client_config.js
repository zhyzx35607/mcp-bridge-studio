import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/connection-playground-server.mjs");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
const tempRoot = process.env.TMPDIR || tmpdir();
const temporaryDirectory = await mkdtemp(join(tempRoot, "mcp-client-config-smoke-"));
const profile = {
  id: "mcp-client-config-smoke",
  name: "客户端配置冒烟示例",
  transport: "stdio",
  command: process.execPath,
  args: [exampleServer],
  cwd: projectRoot,
  env: { MCP_CLIENT_CONFIG_SMOKE_TOKEN: "mcp-client-config-secret-value" },
};
let app;

try {
  app = await startApp();

  await request(app.baseUrl, "/api/connections", { connection: profile });

  const disconnectedResponse = await fetch(`${app.baseUrl}/api/connections/${profile.id}/client-config`);
  const disconnectedPayload = await disconnectedResponse.json().catch(() => ({}));
  assert.ok(!disconnectedResponse.ok, "client config preview is unavailable before connecting the saved MCP server");
  assert.match(disconnectedPayload.error ?? "", /[\u4e00-\u9fff]/, "the disconnected response includes a readable Chinese failure message");
  assertNoCredentials(disconnectedPayload);

  const connected = await request(app.baseUrl, `/api/connections/${profile.id}/connect`, {});
  assert.equal(connected.state?.activeId, profile.id, "the saved MCP connection becomes active");
  assert.equal(connected.state?.connections.find((connection) => connection.id === profile.id)?.status, "connected");

  const state = await request(app.baseUrl, "/api/playground/state");
  assert.equal(state.profileId, profile.id, "the playground identifies the connected saved profile");
  assert.ok(state.tools.some((tool) => tool.name === "greet"), "the real local MCP server exposes the greet tool");
  const toolsPayload = await request(app.baseUrl, "/api/tools");
  const tools = Array.isArray(toolsPayload) ? toolsPayload : toolsPayload.tools;
  assert.ok(tools.some((tool) => tool.name === "greet"), "the HTTP workbench discovers the real server's greet tool");

  const configResponse = await fetch(`${app.baseUrl}/api/connections/${profile.id}/client-config`, {
    headers: { Accept: "application/json" },
  });
  const configPayload = await configResponse.json().catch(() => ({}));
  assert.ok(configResponse.ok, `the connected client-config endpoint returns HTTP ${configResponse.status}: ${JSON.stringify(configPayload)}`);
  assertNoCredentials(configPayload);

  const config = configPayload.config ?? configPayload.configuration ?? configPayload.clientConfig ?? configPayload;
  assert.ok(config && typeof config === "object" && config.mcpServers, "the response contains an MCP client configuration");
  const serverConfig = config.mcpServers[profile.name];
  assert.ok(serverConfig, "mcpServers identifies the saved connection by its display name");
  assert.equal(serverConfig.command, profile.command, "the client configuration preserves the executable");
  assert.deepEqual(serverConfig.args, profile.args, "the client configuration preserves the MCP server arguments");
  assert.equal(serverConfig.cwd, profile.cwd, "the client configuration preserves the working directory");

  const responseConnectionId = configPayload.connectionId
    ?? configPayload.profileId
    ?? configPayload.connection?.id
    ?? configPayload.profile?.id
    ?? configPayload.id;
  if (responseConnectionId !== undefined) {
    assert.equal(responseConnectionId, profile.id, "the preview is associated with the requested saved connection");
  } else {
    assert.equal(Object.keys(config.mcpServers)[0], profile.name, "the configuration entry keeps the requested connection identity");
  }

  const preview = configPayload.preview
    ?? configPayload.previewText
    ?? configPayload.previewJson
    ?? configPayload.json;
  assert.equal(typeof preview, "string", "the endpoint makes a textual JSON preview available");
  const previewConfig = JSON.parse(preview);
  assert.deepEqual(previewConfig.mcpServers, config.mcpServers, "the preview renders the returned MCP client configuration");
  assertNoCredentials(preview);

  console.log("MCP client config smoke passed: connected a real local MCP server, discovered tools, validated the saved connection preview, protected credentials, and checked the disconnected error.");
} finally {
  try {
    if (app) await stopApp(app.child);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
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
      } catch {}
      await delay(200);
    }
    throw new Error(`The MCP client config app did not become ready:\n${output}`);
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

async function request(baseUrl, route, body) {
  const response = await fetch(`${baseUrl}${route}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${route} returned HTTP ${response.status}: ${JSON.stringify(payload)}`);
  assertNoCredentials(payload);
  return payload;
}

function assertNoCredentials(payload) {
  const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
  assert.ok(!serialized.includes(profile.env.MCP_CLIENT_CONFIG_SMOKE_TOKEN), "API responses and previews never expose saved credential values");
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
