import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createInterface } from "node:readline";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = path.join(projectRoot, "examples/tool-call-recipe/server.mjs");
const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "tool-call-recipe-shutdown-"));

try {
  for (const [signal, expectedExitCode] of [["SIGTERM", 143], ["SIGINT", 130]]) {
    const child = spawn(process.execPath, [serverPath], {
      cwd: temporaryRoot,
      env: { ...process.env, TMPDIR: temporaryRoot, TMP: temporaryRoot, TEMP: temporaryRoot },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });

    try {
      await waitForSampleRoot(temporaryRoot, child, () => stderr);
      await initializeServer(child, () => stderr);
      const exited = waitForExit(child);
      assert.equal(child.kill(signal), true, `${signal} reaches the example server`);
      const result = await Promise.race([
        exited,
        delay(5_000).then(() => { throw new Error(`${signal} shutdown timed out:\n${stderr}`); }),
      ]);
      assert.deepEqual(result, { code: expectedExitCode, signal: null }, `${signal} is handled with its conventional exit code`);
      assert.deepEqual(await sampleDirectories(temporaryRoot), [], `${signal} removes the temporary sample directory`);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await waitForExit(child).catch(() => {});
      }
    }
  }

  console.log("Tool-call recipe signal shutdown smoke test passed.");
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}

async function waitForSampleRoot(directory, child, getStderr) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const sampleRoots = await sampleDirectories(directory);
    if (sampleRoots.length > 0) return sampleRoots[0];
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Example server exited before creating its sample directory:\n${getStderr()}`);
    }
    await delay(25);
  }
  throw new Error(`Example server did not create its sample directory:\n${getStderr()}`);
}

async function sampleDirectories(directory) {
  return (await readdir(directory)).filter((entry) => entry.startsWith("mcp-tool-call-recipe-"));
}

async function initializeServer(child, getStderr) {
  const lines = createInterface({ input: child.stdout });
  let handleLine;
  let handleExit;
  const responsePromise = new Promise((resolveResponse, rejectResponse) => {
    handleLine = (line) => {
      try {
        const message = JSON.parse(line);
        if (message.id === 1) resolveResponse(message);
      } catch {}
    };
    handleExit = (code, signal) => rejectResponse(new Error(`Example server exited before MCP initialization (${signal ?? code}):\n${getStderr()}`));
    lines.on("line", handleLine);
    child.once("exit", handleExit);
  });

  try {
    child.stdin.write(`${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "tool-call-recipe-shutdown-smoke", version: "1.0.0" },
      },
    })}\n`);
    const response = await Promise.race([
      responsePromise,
      delay(5_000).then(() => { throw new Error(`Example server did not initialize over stdio:\n${getStderr()}`); }),
    ]);
    assert.ok(response.result?.protocolVersion, "the example server completes its MCP initialization");
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);
  } finally {
    lines.off("line", handleLine);
    child.off("exit", handleExit);
    lines.close();
  }
}

function waitForExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolveExit) => {
    child.once("exit", (code, signal) => resolveExit({ code, signal }));
  });
}
