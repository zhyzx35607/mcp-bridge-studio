import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/connection-playground-server.mjs");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
const temporaryDirectory = await mkdtemp(join(tmpdir(), "server-import-e2e-smoke-"));
const configPath = join(temporaryDirectory, "mcp-config.json");
const serverName = "server-import-e2e-smoke";
const envName = "SERVER_IMPORT_SMOKE_VALUE";
const envValue = "previewed-env-value";
const config = {
  mcpServers: {
    "server-import-e2e-failing": {
      command: join(temporaryDirectory, "missing-mcp-command"),
    },
    [serverName]: {
      command: process.execPath,
      args: [exampleServer],
      env: { [envName]: envValue },
    },
  },
};
await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
const configText = await readFile(configPath, "utf8");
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
  await waitForApp();

  const preview = await request("/api/server-import/preview", { text: configText });
  assert.ok(Array.isArray(preview.servers), "preview returns imported servers");
  assert.equal(preview.servers.length, 2, "preview finds both configured servers");
  const server = preview.servers.find(({ name }) => name === serverName);
  assert.ok(server, "preview includes the working local server");
  assert.ok(JSON.stringify(server).includes(serverName), "preview displays the server name");
  assert.equal(server.command, process.execPath, "preview displays the executable");
  assert.ok(server.args.includes(exampleServer), "preview displays the server arguments");
  assert.equal(server.env?.[envName], envValue, "preview displays configured environment variables");

  const importResult = await request("/api/server-import/import", { servers: preview.servers });
  assert.equal(importResult.servers.length, 2, "import reports both servers in one request");
  const failedImport = importResult.servers.find(({ name }) => name === "server-import-e2e-failing");
  const successfulImport = importResult.servers.find(({ name }) => name === serverName);
  assert.equal(failedImport.connectionStatus, "failed", "a failed server is reported independently");
  assert.equal(failedImport.connected, false, "the failed server remains disconnected");
  assert.equal(successfulImport.connectionStatus, "connected", "a failed server does not block the successful import");
  assert.equal(successfulImport.connected, true, "the successful server connects during the mixed import");
  assert.ok(successfulImport.id, "import result includes the connection ID for UI navigation");
  const importedConnections = await request("/api/connections");
  assert.equal(importedConnections.connections.length, 2, "import saves both server profiles");
  const imported = importedConnections.connections.find(({ id }) => id === successfulImport.id);
  assert.ok(imported, "import result ID identifies the saved successful connection");
  assert.ok(imported.id && imported.name, "imported connection has an ID and name");
  assert.equal(imported.command, process.execPath, "the imported connection keeps its executable");
  assert.ok(imported.args.includes(exampleServer), "the imported connection keeps its arguments");

  const connected = await request(`/api/connections/${encodeURIComponent(imported.id)}/connect`, {});
  assert.equal(connected.state?.activeId, imported.id, "the imported MCP server connects through the app API");
  const state = await request("/api/playground/state");
  const greet = state.tools.find((tool) => tool.name === "greet");
  assert.ok(greet, "the live local server exposes its greet tool");

  const call = await request("/api/playground/tools/greet/call", {
    arguments: { name: "Ada", tone: "professional", excited: true },
  });
  assert.equal(call.result.structuredContent.greeting, "Good day, Ada!", "a discovered tool executes on the real local MCP server");

  const repeatedResult = await request("/api/server-import/import", { servers: preview.servers });
  assert.ok(repeatedResult.servers.every(({ status }) => status === "duplicate"), "re-import reports existing profiles as duplicates");
  assert.deepEqual(
    repeatedResult.servers.map(({ id }) => id),
    importResult.servers.map(({ id }) => id),
    "re-import preserves each connection identity even when one connection fails",
  );
  const repeatedImport = await request("/api/connections");
  assert.equal(repeatedImport.connections.length, 2, "re-import does not create duplicate connections");
  assert.ok(repeatedImport.connections.some(({ id }) => id === imported.id), "re-import preserves the successful connection identity");

  console.log("Server import E2E smoke passed: isolated a failed import, connected and called a live tool, exposed IDs, and confirmed repeat imports are idempotent.");
} finally {
  if (child.exitCode === null) {
    await request("/api/playground/disconnect", {}).catch(() => {});
    await stopApp();
  }
  await rm(temporaryDirectory, { recursive: true, force: true });
}

async function request(route, body) {
  const response = await fetch(`${baseUrl}${route}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${route} returned HTTP ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

async function waitForApp() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`App exited early (${child.exitCode ?? child.signalCode}):\n${output}`);
    try {
      const response = await fetch(`${baseUrl}/api/connections`);
      if (response.ok) return;
    } catch {}
    await delay(200);
  }
  throw new Error(`App did not become ready after 60 seconds:\n${output}`);
}

async function stopApp() {
  if (child.exitCode !== null || child.signalCode !== null) return;
  signalProcessTree("SIGTERM");
  await Promise.race([new Promise((resolveExit) => child.once("exit", resolveExit)), delay(2000)]);
  if (child.exitCode === null && child.signalCode === null) signalProcessTree("SIGKILL");
}

function signalProcessTree(signal) {
  if (process.platform === "win32") {
    child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (child.pid !== undefined) {
    try { process.kill(-child.pid, signal); } catch {}
  }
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
