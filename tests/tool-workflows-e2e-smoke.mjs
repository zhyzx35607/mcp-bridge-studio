import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exampleServer = resolve(projectRoot, "examples/tool-recipes/server.mjs");
const notesDirectory = resolve(projectRoot, "examples/tool-recipes/notes");
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const temporaryRoot = resolve(projectRoot, ".tmp");
await mkdir(temporaryRoot, { recursive: true });
const workingDirectory = await mkdtemp(resolve(temporaryRoot, "tool-workflows-smoke-"));
const outputPath = resolve(workingDirectory, "notes-index.md");
const app = spawn(process.execPath, ["--import", "tsx", resolve(projectRoot, "src/server.ts")], {
  cwd: workingDirectory,
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
  detached: process.platform !== "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
let appOutput = "";
app.stdout.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });
app.stderr.setEncoding("utf8").on("data", (chunk) => { appOutput += chunk; });

function signalProcessTree(target, signal) {
  if (process.platform === "win32") target.kill(signal === "SIGKILL" ? "SIGTERM" : signal);
  else if (target.pid !== undefined) {
    try { process.kill(-target.pid, signal); } catch { /* The process group may have exited. */ }
  }
}

async function request(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${path} returned HTTP ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

try {
  await waitForApp();
  const connection = await request("/api/playground/connect", {
    profile: {
      id: "tool-workflows-smoke",
      name: "工具流程示例服务器",
      transport: "stdio",
      command: process.execPath,
      args: [exampleServer],
      cwd: projectRoot,
    },
  });
  assert.equal(connection.state?.connected, true, "the real example MCP server connects over stdio");

  const state = await request("/api/playground/state");
  const serverId = state.profile?.id ?? state.activeProfile?.id ?? "tool-workflows-smoke";
  assert.ok(state.tools.some((tool) => tool.name === "read_notes_directory"));
  assert.ok(state.tools.some((tool) => tool.name === "write_markdown_index"));

  const definition = {
    name: "读取并生成笔记索引",
    serverId,
    steps: [
      { id: "read", tool: "read_notes_directory", arguments: { directory: notesDirectory } },
      {
        id: "write",
        tool: "write_markdown_index",
        arguments: {
          outputPath,
          notes: { $step: "read", path: "structuredContent.notes" },
        },
      },
    ],
  };

  const saved = await request("/api/tool-workflows", definition);
  const workflowId = saved.workflow?.id ?? saved.chain?.id;
  assert.ok(workflowId, "saving a workflow returns its id");

  const listed = await request("/api/tool-workflows");
  const reopened = (listed.workflows ?? listed.chains)?.find((workflow) => workflow.id === workflowId);
  assert.equal(reopened?.steps.length, 2, "the saved workflow is available after loading it again");
  assert.deepEqual(reopened.steps[1].arguments.notes, {
    $step: "read",
    path: "structuredContent.notes",
  });

  const runResponse = await request(`/api/tool-workflows/${workflowId}/run`, {});
  const successfulRun = runResponse.workflow?.lastRun ?? runResponse.chain?.lastRun;
  assert.equal(successfulRun.status, "success", JSON.stringify(successfulRun, null, 2));
  assert.deepEqual(successfulRun.steps.map((step) => step.status), ["success", "success"]);
  const actualNotes = successfulRun.steps[0].result.structuredContent.notes;
  assert.ok(actualNotes.length > 0, "the first tool returned real notes");
  assert.deepEqual(successfulRun.steps[1].arguments.notes, actualNotes,
    "the second MCP tool received the first tool's actual structured output");
  assert.equal(successfulRun.steps[1].result.structuredContent.noteCount, actualNotes.length);
  const generatedIndex = await readFile(outputPath, "utf8");
  assert.match(generatedIndex, /# 笔记索引/);
  assert.ok(actualNotes.every((note) => generatedIndex.includes(note.title)));

  const history = await request("/api/tool-call-history");
  const workflowCalls = history.calls.filter((call) =>
    call.serverId === serverId && ["read_notes_directory", "write_markdown_index"].includes(call.toolName));
  assert.deepEqual(workflowCalls.map((call) => call.toolName).sort(), ["read_notes_directory", "write_markdown_index"]);
  assert.ok(workflowCalls.every((call) => call.status === "success"), "both MCP calls appear in call history");

  const failedDefinition = {
    ...definition,
    steps: [
      { ...definition.steps[0], arguments: { directory: resolve(workingDirectory, "missing-notes") } },
      definition.steps[1],
    ],
  };
  const updateResponse = await fetch(`${baseUrl}/api/tool-workflows/${workflowId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(failedDefinition),
  });
  const updated = await updateResponse.json();
  assert.ok(updateResponse.ok, `updating the failure case returned HTTP ${updateResponse.status}: ${JSON.stringify(updated)}`);
  const failedResponse = await request(`/api/tool-workflows/${workflowId}/run`, {});
  const failedRun = failedResponse.workflow?.lastRun ?? failedResponse.chain?.lastRun;
  assert.equal(failedRun.status, "failed");
  assert.deepEqual(failedRun.steps.map((step) => step.status), ["failed", "skipped"]);
  assert.match(failedRun.steps[0].error, /ENOENT|no such file/i, "the failed step retains the original MCP error");

  console.log("工具流程端到端冒烟通过：连接真实 stdio MCP 服务器、保存并重载流程、传递第一步实际结果、生成索引、记录调用历史并保留失败步骤原始错误。");
} finally {
  if (app.exitCode === null) {
    await fetch(`${baseUrl}/api/playground/disconnect`, { method: "POST" }).catch(() => {});
    signalProcessTree(app, "SIGTERM");
    await Promise.race([new Promise((resolveExit) => app.once("exit", resolveExit)), delay(2000)]);
    signalProcessTree(app, "SIGKILL");
    if (app.exitCode === null) await Promise.race([new Promise((resolveExit) => app.once("exit", resolveExit)), delay(2000)]);
  }
  await rm(workingDirectory, { recursive: true, force: true });
}

async function waitForApp() {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (app.exitCode !== null) throw new Error(`Node app exited early:\n${appOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/playground/state`);
      if (response.ok) return;
    } catch { /* The HTTP listener is starting. */ }
    await delay(200);
  }
  throw new Error(`Node app did not become ready:\n${appOutput}`);
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolveListen);
  });
  const address = probe.address();
  assert.ok(address && typeof address === "object");
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}
