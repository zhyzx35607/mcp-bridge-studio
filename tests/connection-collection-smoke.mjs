import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/connection-playground-server.mjs");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
const tempRoot = resolve(projectRoot, ".tmp");
await mkdir(tempRoot, { recursive: true });
const storageDirectory = await mkdtemp(resolve(tempRoot, "connection-collection-smoke-"));
const stdioSecret = "stdio-secret-value";
const httpSecret = "http-secret-value";
const exportClients = [
  { client: "claude-desktop", filename: "claude_desktop_config.json", section: "mcpServers" },
  { client: "cursor", filename: "mcp.json", section: "mcpServers" },
  { client: "vscode", filename: "mcp-config.json", section: "mcpServers", stdioType: "stdio", httpType: "http" },
];
let child;
let rejectingHttpServer;

try {
  const first = await startApp(storageDirectory);
  child = first.child;
  const connection = {
    id: "connection-collection-smoke",
    name: "本地问候服务",
    transport: "stdio",
    command: process.execPath,
    args: [exampleServer],
    cwd: projectRoot,
  };
  const connectionWithEnv = { ...connection, env: { CONNECTION_COLLECTION_SMOKE_SECRET: stdioSecret } };

  const saved = await request(first.baseUrl, "/api/connections", { connection: connectionWithEnv });
  assert.equal(saved.connection.id, connection.id);
  assert.equal(saved.connection.name, connection.name);
  assert.equal(saved.connection.status, "disconnected");
  assert.deepEqual(saved.connection.health, { status: "disconnected" }, "a saved connection starts without connection history");
  assert.equal(saved.connection.env, undefined, "saving a stdio connection does not return its environment secrets");

  const publicConnections = await request(first.baseUrl, "/api/connections");
  assert.equal(publicConnections.connections.find((item) => item.id === connection.id)?.env, undefined, "the connection collection omits stdio environment secrets");
  const publicProfiles = await request(first.baseUrl, "/api/playground/profiles");
  assert.equal(publicProfiles.profiles.find((item) => item.id === connection.id)?.env, undefined, "the playground profile list omits stdio environment secrets");

  const resaved = await request(first.baseUrl, "/api/playground/profiles", { profile: connection });
  assert.equal(resaved.profile.env, undefined, "saving an existing profile without env does not return its environment secrets");
  assert.deepEqual(await storedProfile(storageDirectory, connection.id), connectionWithEnv, "updating a profile without env preserves the saved environment secrets");

  const rejectionProbe = await startRejectingHttpServer();
  rejectingHttpServer = rejectionProbe.server;
  const httpConnection = {
    id: "connection-collection-http-smoke",
    name: "HTTP MCP 服务",
    transport: "http",
    url: rejectionProbe.url,
    headers: { Authorization: `Bearer ${httpSecret}` },
  };
  const savedHttp = await request(first.baseUrl, "/api/connections", { connection: httpConnection });
  assert.equal(savedHttp.connection.headers, undefined, "saving an HTTP connection does not return its request headers");
  assert.deepEqual(savedHttp.connection.health, { status: "disconnected" }, "a saved HTTP connection starts disconnected");
  const publicConnectionsWithHttp = await request(first.baseUrl, "/api/connections");
  assert.equal(publicConnectionsWithHttp.connections.find((item) => item.id === httpConnection.id)?.headers, undefined, "the connection collection omits HTTP request headers");
  const publicProfilesWithHttp = await request(first.baseUrl, "/api/playground/profiles");
  assert.equal(publicProfilesWithHttp.profiles.find((item) => item.id === httpConnection.id)?.headers, undefined, "the playground profile list omits HTTP request headers");

  const resavedHttp = await request(first.baseUrl, "/api/connections", {
    connection: { id: httpConnection.id, name: httpConnection.name, transport: httpConnection.transport, url: httpConnection.url },
  });
  assert.equal(resavedHttp.connection.headers, undefined, "updating an HTTP connection without headers does not return its request secrets");
  assert.deepEqual(await storedProfile(storageDirectory, httpConnection.id), httpConnection, "updating a connection without headers preserves the saved request headers");

  for (const format of exportClients) {
    const stdioExport = await fetchConnectionExport(first.baseUrl, connection.id, format.client);
    assert.equal(stdioExport.response.status, 200, `${format.client} stdio export succeeds`);
    assert.equal(stdioExport.response.headers.get("cache-control"), "no-store", `${format.client} credential export is not cached`);
    assert.equal(stdioExport.payload.client, format.client);
    assert.equal(stdioExport.payload.filename, format.filename);
    assert.deepEqual(JSON.parse(stdioExport.payload.content), {
      [format.section]: {
        [connection.name]: {
          ...(format.stdioType ? { type: format.stdioType } : {}),
          command: connection.command,
          args: connection.args,
          cwd: connection.cwd,
          env: connectionWithEnv.env,
        },
      },
    }, `${format.client} stdio export includes its saved environment credential and connection settings`);

    const httpExport = await fetchConnectionExport(first.baseUrl, httpConnection.id, format.client);
    if (format.client === "claude-desktop") {
      assert.equal(httpExport.response.status, 400, "Claude Desktop rejects HTTP profiles that require a connector instead of a local JSON config");
      assert.match(httpExport.payload.error, /连接器/);
      assert.match(httpExport.payload.error, /Cursor/);
      assert.match(httpExport.payload.error, /VS Code Copilot/);
      assert.equal(httpExport.payload.content, undefined, "an unsupported Claude Desktop HTTP export does not generate misleading configuration");
      assertNoSecrets(httpExport.payload);
      continue;
    }
    assert.equal(httpExport.response.status, 200, `${format.client} HTTP export succeeds`);
    assert.equal(httpExport.response.headers.get("cache-control"), "no-store", `${format.client} credential export is not cached`);
    assert.equal(httpExport.payload.client, format.client);
    assert.equal(httpExport.payload.filename, format.filename);
    assert.deepEqual(JSON.parse(httpExport.payload.content), {
      [format.section]: {
        [httpConnection.name]: {
          ...(format.httpType ? { type: format.httpType } : {}),
          url: httpConnection.url,
          headers: httpConnection.headers,
        },
      },
    }, `${format.client} HTTP export includes its saved request-header credential and connection settings`);
  }

  const invalidExport = await fetchConnectionExport(first.baseUrl, connection.id, "unsupported-client");
  assert.equal(invalidExport.response.status, 400, "an unsupported export client is rejected");
  const missingExport = await fetchConnectionExport(first.baseUrl, "missing-connection", "cursor");
  assert.equal(missingExport.response.status, 404, "an export for a missing saved connection is rejected");

  const rejectedHttpResponse = await fetch(`${first.baseUrl}/api/connections/${httpConnection.id}/connect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const rejectedHttp = await rejectedHttpResponse.json();
  assert.equal(rejectedHttpResponse.status, 502, "the HTTP endpoint rejects the real MCP connection attempt");
  assertNoSecrets(rejectedHttp);
  const rejectedHttpConnection = rejectedHttp.state.connections.find((item) => item.id === httpConnection.id);
  assert.equal(rejectedHttpConnection.status, "error");
  assert.equal(rejectedHttpConnection.lastError, rejectedHttpConnection.health.lastError);
  assert.ok(rejectedHttpConnection.health.lastError, "the rejected HTTP connection has a diagnostic");
  assertTimestamp(rejectedHttpConnection.health.lastAttemptAt, "the HTTP connection records its failed attempt");

  const renamed = await request(first.baseUrl, `/api/connections/${connection.id}`, { name: "本地问候工具" }, "PATCH");
  assert.equal(renamed.connection.name, "本地问候工具");

  const connected = await request(first.baseUrl, `/api/connections/${connection.id}/connect`, {});
  assert.equal(connected.state?.activeId, connection.id, "the saved local MCP server becomes active");
  assert.equal(connected.state?.connections.find((item) => item.id === connection.id)?.status, "connected");
  assert.equal(connected.state?.connections.find((item) => item.id === connection.id)?.env, undefined, "connect responses omit stdio environment secrets");
  const successfulConnection = connected.state.connections.find((item) => item.id === connection.id);
  const successfulHealth = successfulConnection.health;
  assert.equal(successfulHealth.status, "connected");
  assert.equal(successfulHealth.lastError, undefined);
  assertTimestamp(successfulHealth.lastAttemptAt, "a successful connection records its attempt time");
  assertTimestamp(successfulHealth.lastConnectedAt, "a successful connection records its connection time");
  assert.ok(Date.parse(successfulHealth.lastConnectedAt) >= Date.parse(successfulHealth.lastAttemptAt));
  assert.equal(successfulConnection.lastAttemptAt, successfulHealth.lastAttemptAt);
  assert.equal(successfulConnection.lastConnectedAt, successfulHealth.lastConnectedAt);
  const playgroundState = await request(first.baseUrl, "/api/playground/state");
  assert.equal(playgroundState.profile?.env, undefined, "the active playground state omits stdio environment secrets");
  assert.equal(playgroundState.profileId, connection.id);
  assert.deepEqual(playgroundState.connectionHealth[connection.id], successfulHealth, "the playground state exposes the active connection's health");
  assert.deepEqual(playgroundState.connectionHealth[httpConnection.id], rejectedHttpConnection.health, "the playground state keeps health for saved inactive connections");
  const firstTools = await request(first.baseUrl, "/api/tools");
  assert.ok((firstTools.tools ?? firstTools).some((tool) => tool.name === "greet"), "the live server's tool list is available");

  const brokenConnection = {
    id: "connection-collection-failure-probe",
    name: "无法启动的服务",
    transport: "stdio",
    command: resolve(projectRoot, "missing-mcp-server-command"),
    args: [],
    cwd: projectRoot,
  };
  await request(first.baseUrl, "/api/connections", { connection: brokenConnection });
  const failureResponse = await fetch(`${first.baseUrl}/api/connections/${brokenConnection.id}/connect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const failure = await failureResponse.json();
  assert.equal(failureResponse.status, 502);
  assert.match(failure.error, /^连接失败：.+请检查 MCP 服务器是否可启动/);
  assertNoSecrets(failure);
  const failedConnection = failure.state.connections.find((item) => item.id === brokenConnection.id);
  assert.equal(failedConnection.status, "error", "a failed connection remains saved with its error status");
  const failedHealth = failedConnection.health;
  assert.equal(failedHealth.status, "error");
  assert.equal(failedConnection.lastError, failedHealth.lastError);
  assert.equal(typeof failedHealth.lastError, "string");
  assert.ok(failure.error.includes(failedHealth.lastError), "the failed connection response includes the health diagnostic");
  assertTimestamp(failedHealth.lastAttemptAt, "a failed connection records its attempt time");
  assert.equal(failedHealth.lastConnectedAt, undefined, "a connection that never opened has no successful connection timestamp");

  const deletionProbe = { ...connection, id: "connection-collection-delete-probe", name: "待删除连接" };
  await request(first.baseUrl, "/api/connections", { connection: deletionProbe });
  await request(first.baseUrl, `/api/connections/${deletionProbe.id}/connect`, {});

  await stopApp(child);
  child = undefined;

  const restarted = await startApp(storageDirectory);
  child = restarted.child;
  const savedAgain = await request(restarted.baseUrl, "/api/connections");
  assert.ok(savedAgain.connections.some((item) => item.id === connection.id && item.name === "本地问候工具"), "the renamed connection survives an app restart");
  assert.equal(savedAgain.connections.find((item) => item.id === connection.id)?.command, process.execPath, "the local connection settings were saved");
  assert.deepEqual(await storedProfile(storageDirectory, connection.id), { ...connectionWithEnv, name: "本地问候工具" }, "stdio secrets survive an app restart");
  assert.deepEqual(await storedProfile(storageDirectory, httpConnection.id), httpConnection, "HTTP secrets survive an app restart");
  const disconnectedAgain = savedAgain.connections.find((item) => item.id === connection.id);
  assert.equal(disconnectedAgain.status, "disconnected", "an app restart clears live connection status");
  assert.deepEqual(disconnectedAgain.health, { ...successfulHealth, status: "disconnected" }, "the app retains successful connection history across restart");
  assert.deepEqual(savedAgain.connections.find((item) => item.id === brokenConnection.id)?.health, failedHealth, "failed connection health survives an app restart");
  assert.deepEqual(savedAgain.connections.find((item) => item.id === httpConnection.id)?.health, rejectedHttpConnection.health, "sanitized HTTP failure health survives an app restart");

  const repairedConnection = { ...connection, id: brokenConnection.id, name: brokenConnection.name };
  await request(restarted.baseUrl, "/api/connections", { connection: repairedConnection });
  const recovered = await request(restarted.baseUrl, `/api/connections/${brokenConnection.id}/connect`, {});
  const recoveredHealth = recovered.state.connections.find((item) => item.id === brokenConnection.id)?.health;
  assert.equal(recoveredHealth.status, "connected", "a repaired connection opens successfully");
  assert.equal(recoveredHealth.lastError, undefined, "a successful retry clears the previous diagnostic");
  assertTimestamp(recoveredHealth.lastAttemptAt, "the retry records a new attempt time");
  assertTimestamp(recoveredHealth.lastConnectedAt, "the retry records its successful connection time");
  assert.ok(Date.parse(recoveredHealth.lastAttemptAt) >= Date.parse(failedHealth.lastAttemptAt));
  await request(restarted.baseUrl, `/api/connections/${brokenConnection.id}`, undefined, "DELETE");
  const stateAfterRecoveryDelete = await request(restarted.baseUrl, "/api/playground/state");
  assert.equal(stateAfterRecoveryDelete.connectionHealth[brokenConnection.id], undefined, "deleting a connection removes its health entry");

  await request(restarted.baseUrl, `/api/connections/${deletionProbe.id}`, undefined, "DELETE");
  const stateAfterDelete = await request(restarted.baseUrl, "/api/playground/state");
  assert.notEqual(stateAfterDelete.profile?.id, deletionProbe.id, "deleting the last remembered connection clears its stale selection");

  const reconnected = await request(restarted.baseUrl, `/api/connections/${connection.id}/connect`, {});
  assert.equal(reconnected.state?.activeId, connection.id, "the saved connection can be opened after restart");
  assert.equal(reconnected.state?.connections.find((item) => item.id === connection.id)?.status, "connected");
  const reopenedTools = await request(restarted.baseUrl, "/api/tools");
  assert.ok((reopenedTools.tools ?? reopenedTools).some((tool) => tool.name === "greet"), "tools are visible after reconnecting");
  console.log("Connection collection smoke passed: persisted connection health, protected credentials, recovered failed connections, and reopened tools after restart.");
} finally {
  if (child) await stopApp(child);
  if (rejectingHttpServer) {
    rejectingHttpServer.closeAllConnections();
    await new Promise((resolveClose, reject) => rejectingHttpServer.close((error) => error ? reject(error) : resolveClose()));
  }
  await rm(storageDirectory, { recursive: true, force: true });
}

async function startApp(cwd) {
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const processChild = spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts")], {
    cwd,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  processChild.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  processChild.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (processChild.exitCode !== null) throw new Error(`The app exited early:\n${output}`);
    try {
      const response = await fetch(`${baseUrl}/api/connections`);
      if (response.ok) return { child: processChild, baseUrl };
    } catch {
      // The HTTP listener is still starting.
    }
    await delay(200);
  }
  await stopApp(processChild);
  throw new Error(`The connection collection did not become ready:\n${output}`);
}

async function stopApp(processChild) {
  if (processChild.exitCode !== null) return;
  if (process.platform === "win32") processChild.kill("SIGTERM");
  else if (processChild.pid !== undefined) {
    try { process.kill(-processChild.pid, "SIGTERM"); } catch { /* The process group may have exited. */ }
  }
  await Promise.race([new Promise((resolveExit) => processChild.once("exit", resolveExit)), delay(1500)]);
  if (processChild.exitCode === null) {
    if (process.platform === "win32") processChild.kill("SIGKILL");
    else if (processChild.pid !== undefined) {
      try { process.kill(-processChild.pid, "SIGKILL"); } catch { /* The process group may have exited. */ }
    }
  }
}

async function request(baseUrl, route, body, method = body === undefined ? "GET" : "POST") {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${route} returned HTTP ${response.status}: ${JSON.stringify(payload)}`);
  assertNoSecrets(payload);
  return payload;
}

async function fetchConnectionExport(baseUrl, connectionId, client) {
  const response = await fetch(`${baseUrl}/api/connections/${encodeURIComponent(connectionId)}/export?client=${encodeURIComponent(client)}`);
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

function assertNoSecrets(payload) {
  const serialized = JSON.stringify(payload);
  for (const secret of [stdioSecret, httpSecret]) {
    assert.ok(!serialized.includes(secret), "public connection responses omit saved credential values, including diagnostics");
  }
}

function assertTimestamp(value, message) {
  assert.equal(typeof value, "string", message);
  assert.ok(Number.isFinite(Date.parse(value)), message);
}

async function startRejectingHttpServer() {
  const server = createHttpServer((request, response) => {
    response.writeHead(500, { "Content-Type": "text/plain" });
    response.end(`MCP connection rejected for ${request.headers.authorization}`);
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string", "the local HTTP rejection probe has a port");
  return { server, url: `http://127.0.0.1:${address.port}/mcp` };
}

async function storedProfile(storageDirectory, id) {
  const storagePath = resolve(storageDirectory, ".tmp/connection-playground-profiles.json");
  const stored = JSON.parse(await readFile(storagePath, "utf8"));
  return stored.profiles.find((profile) => profile.id === id);
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("Could not choose a local smoke-test port");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
