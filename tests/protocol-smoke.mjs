import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDirectory = resolve(projectRoot, "tests/fixtures");
const port = process.env.SMOKE_PORT ? Number(process.env.SMOKE_PORT) : await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const child = spawn("npm", ["run", "dev", "--", "--demo", fixtureDirectory], {
  cwd: projectRoot,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
child.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });

const client = new Client({ name: "mcp-bridge-protocol-smoke", version: "1.0.0" });
function signalProcessTree(signal) {
  if (process.platform === "win32") {
    child.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  } else if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
    } catch {
      // The process group may already have exited.
    }
  }
}

try {
  let ready = false;
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Bridge exited early (${processState(child)}):\n${output}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/tools`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // The HTTP listener is still starting.
    }
    await delay(250);
  }
  assert.ok(ready, `Bridge did not become ready after 75 seconds (${processState(child)}):\n${output}`);

  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
  const { tools } = await client.listTools();
  assert.ok(tools.some(({ name }) => name === "list_directory"), "list_directory is exposed over MCP");
  assert.ok(tools.some(({ name }) => name === "read_file"), "read_file is exposed over MCP");

  const listing = await client.callTool({ name: "list_directory", arguments: { path: fixtureDirectory } });
  assert.notEqual(listing.isError, true, JSON.stringify(listing));
  assert.ok(JSON.stringify(listing).includes("hello.txt"), "the selected fixture directory is listable");

  const file = await client.callTool({ name: "read_file", arguments: { path: resolve(fixtureDirectory, "hello.txt") } });
  assert.notEqual(file.isError, true, JSON.stringify(file));
  assert.ok(JSON.stringify(file).includes("MCP bridge smoke fixture"), "the fixture file is readable");
  console.log("Streamable HTTP SDK smoke passed: listed and read the selected fixture directory.");
} finally {
  await client.close().catch(() => {});
  signalProcessTree("SIGTERM");
  await Promise.race([
    new Promise((resolveExit) => child.once("exit", resolveExit)),
    delay(2000),
  ]);
  signalProcessTree("SIGKILL");
}

function processState(target) {
  if (target.signalCode !== null) return `signal ${target.signalCode}`;
  if (target.exitCode !== null) return `exit ${target.exitCode}`;
  return "still running";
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
