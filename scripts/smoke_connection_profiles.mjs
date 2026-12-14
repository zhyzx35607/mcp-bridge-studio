import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/connection-profiles-server.mjs");
const tsxLoader = fileURLToPath(import.meta.resolve("tsx"));
const temporaryRoot = resolve(projectRoot, ".tmp");
await mkdir(temporaryRoot, { recursive: true });
const storageDirectory = await mkdtemp(resolve(temporaryRoot, "connection-profiles-smoke-"));
let baseUrl;
let app;
let appOutput = "";

try {
  await startApp();

  const profiles = [
    createProfile("alpha", "Alpha 本地服务"),
    createProfile("beta", "Beta 本地服务"),
  ];
  for (const profile of profiles) {
    const saved = await request("/api/playground/profiles", { profile });
    assert.deepEqual(saved.profile, profile, `profile ${profile.id} and its launch settings are saved`);
  }

  const storedProfiles = await request("/api/playground/profiles");
  assert.deepEqual(
    sortProfiles(storedProfiles.profiles),
    sortProfiles(profiles),
    "both profiles and their launch settings are persisted",
  );

  await stopApp(app);
  app = undefined;
  await startApp();

  const restoredProfiles = await request("/api/playground/profiles");
  assert.deepEqual(
    sortProfiles(restoredProfiles.profiles),
    sortProfiles(profiles),
    "both profiles and their launch settings survive a workbench restart",
  );

  for (const profile of profiles) {
    const connected = await request("/api/playground/connect/add", { profile });
    assert.equal(connected.state?.connected, true, `${profile.id} connects over stdio`);
  }

  const sessions = await request("/api/playground/sessions");
  assert.deepEqual(
    sessions.sessions.map(({ id }) => id).sort(),
    profiles.map(({ id }) => id).sort(),
    "both local MCP processes remain connected for switching",
  );

  for (const [index, profile] of profiles.entries()) {
    const switched = await request(`/api/playground/select/${profile.id}`, {});
    assert.equal(switched.state?.profile?.id, profile.id, `the active source switches to ${profile.id}`);

    const discovered = await request("/api/tools");
    const toolName = `identify_${profile.id}`;
    assert.ok(discovered.tools?.some((tool) => tool.name === toolName), `${profile.id} tool is discovered`);
    assert.ok(
      !discovered.tools?.some((tool) => tool.name === `identify_${profiles[1 - index].id}`),
      `${profile.id} discovery does not show the other profile's tool`,
    );

    const call = await request(`/api/tools/${toolName}`, { arguments: { message: "connection profile smoke" } });
    assert.notEqual(call.isError, true, `${profile.id} tool call succeeds`);
    assert.equal(call.structuredContent?.profile, profile.id, `the call is served by ${profile.id}`);
    assert.equal(call.structuredContent?.message, "connection profile smoke");
  }

  console.log("Connection profiles smoke passed: saved and reloaded two stdio profiles, switched sources, discovered and called each profile's tool.");
} finally {
  if (app) {
    await request("/api/playground/disconnect", {}).catch(() => {});
    await stopApp(app);
  }
  await rm(storageDirectory, { recursive: true, force: true });
}

function createProfile(profileId, name) {
  return {
    id: profileId,
    name,
    transport: "stdio",
    command: process.execPath,
    args: [exampleServer, profileId],
    cwd: projectRoot,
  };
}

function sortProfiles(profiles) {
  return [...profiles].sort((left, right) => left.id.localeCompare(right.id));
}

async function startApp() {
  const port = await availablePort();
  baseUrl = `http://127.0.0.1:${port}`;
  appOutput = "";
  app = spawn(process.execPath, ["--import", tsxLoader, resolve(projectRoot, "src/server.ts")], {
    cwd: storageDirectory,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  app.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  app.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
  await waitForApp();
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
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (app.exitCode !== null || app.signalCode !== null) {
      throw new Error(`The workbench exited before becoming ready:\n${appOutput}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/playground/profiles`);
      if (response.ok) return;
    } catch {
      // The workbench HTTP listener is still starting.
    }
    await delay(100);
  }
  throw new Error(`The workbench did not become ready:\n${appOutput}`);
}

async function stopApp(processChild) {
  signalProcessTree(processChild, "SIGTERM");
  await Promise.race([
    new Promise((resolveExit) => processChild.once("exit", resolveExit)),
    delay(1500),
  ]);
  if (processChild.exitCode === null && processChild.signalCode === null) {
    signalProcessTree(processChild, "SIGKILL");
    await Promise.race([
      new Promise((resolveExit) => processChild.once("exit", resolveExit)),
      delay(1000),
    ]);
  }
}

function signalProcessTree(processChild, signal) {
  if (process.platform === "win32") {
    processChild.kill(signal);
    return;
  }
  if (processChild.pid !== undefined) {
    try { process.kill(-processChild.pid, signal); } catch { /* The process group may have exited. */ }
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
