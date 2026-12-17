import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { tmpdir } from "node:os";
import express from "express";
import { mountToolCatalogDiff } from "../src/tool_catalog_diff/router.ts";

const storageDirectory = await mkdtemp(path.join(tmpdir(), "tool-catalog-diff-api-"));
const app = express();
app.use(express.json());

let currentTools = [
  {
    name: "search",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, limit: { type: "integer" } },
      required: ["query"],
    },
  },
];
let connected = true;
let failToListTools = false;
let comparisonRightTools = [
  {
    name: "search",
    description: "Search after upgrade",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "New query description" },
        limit: { type: "number" },
        scope: { type: "string" },
      },
      required: ["query", "limit"],
    },
  },
  { name: "right-only", inputSchema: { type: "object", properties: {} } },
];
const comparisonLeftTools = [
  {
    name: "search",
    description: "Search before upgrade",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Old query description" },
        limit: { type: "integer" },
      },
      required: ["query"],
    },
  },
  { name: "left-only", inputSchema: { type: "object", properties: {} } },
];
const connections = new Map([
  ["server-1", {
    id: "server-1",
    name: "Test server",
    async listTools() {
      if (failToListTools) throw new Error("MCP list failed");
      return currentTools;
    },
  }],
  ["server-2", {
    id: "server-2",
    name: "Comparison server",
    async listTools() {
      if (failToListTools) throw new Error("MCP list failed");
      return comparisonRightTools;
    },
  }],
]);

mountToolCatalogDiff(app, storageDirectory, (serverId) => connected ? connections.get(serverId) : undefined);

const server = createServer(app);
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const address = server.address();
assert.ok(address && typeof address !== "string");
const baseUrl = `http://127.0.0.1:${address.port}`;

async function request(route, { method = "GET", body } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json();
  return { response, payload };
}

try {
  const missingServer = await request("/api/tool-catalog/snapshots", { method: "POST", body: {} });
  assert.equal(missingServer.response.status, 400);

  const savedResult = await request("/api/tool-catalog/snapshots", {
    method: "POST",
    body: { serverId: "server-1" },
  });
  assert.equal(savedResult.response.status, 200);
  assert.equal(savedResult.payload.snapshot.serverId, "server-1");
  assert.equal(savedResult.payload.snapshot.serverName, "Test server");
  const snapshotId = savedResult.payload.snapshot.id;
  assert.ok(snapshotId);

  const filteredList = await request("/api/tool-catalog/snapshots?serverId=server-1");
  assert.equal(filteredList.response.status, 200);
  assert.deepEqual(filteredList.payload.snapshots.map(({ id }) => id), [snapshotId]);
  const otherServerList = await request("/api/tool-catalog/snapshots?serverId=other-server");
  assert.deepEqual(otherServerList.payload.snapshots, []);

  currentTools = comparisonLeftTools;
  const missingCompareParameter = await request("/api/tool-catalog/schema-compare?leftServerId=server-1&rightServerId=server-2");
  assert.equal(missingCompareParameter.response.status, 400);
  const sameServerCompare = await request("/api/tool-catalog/schema-compare?leftServerId=server-1&rightServerId=server-1&toolName=search");
  assert.equal(sameServerCompare.response.status, 400);

  const matchedCompare = await request("/api/tool-catalog/schema-compare?leftServerId=server-1&rightServerId=server-2&toolName=search");
  assert.equal(matchedCompare.response.status, 200);
  assert.deepEqual(matchedCompare.payload.leftServer, { id: "server-1", name: "Test server" });
  assert.deepEqual(matchedCompare.payload.rightServer, { id: "server-2", name: "Comparison server" });
  assert.equal(matchedCompare.payload.status, "matched");
  assert.deepEqual(matchedCompare.payload.leftTool, comparisonLeftTools[0]);
  assert.deepEqual(matchedCompare.payload.rightTool, comparisonRightTools[0]);
  assert.deepEqual(matchedCompare.payload.diff, {
    addedTools: [],
    removedTools: [],
    parameterChanges: [
      {
        toolName: "search",
        name: "limit",
        kind: "changed",
        before: { type: "integer", required: false },
        after: { type: "number", required: true },
        changedFields: ["required", "type"],
      },
      {
        toolName: "search",
        name: "query",
        kind: "changed",
        before: { type: "string", required: true, description: "Old query description" },
        after: { type: "string", required: true, description: "New query description" },
        changedFields: ["description"],
      },
      { toolName: "search", name: "scope", kind: "added", after: { type: "string", required: false } },
    ],
    toolDescriptionChanges: [
      { toolName: "search", before: "Search before upgrade", after: "Search after upgrade" },
    ],
  });

  const leftOnlyCompare = await request("/api/tool-catalog/schema-compare?leftServerId=server-1&rightServerId=server-2&toolName=left-only");
  assert.equal(leftOnlyCompare.response.status, 200);
  assert.equal(leftOnlyCompare.payload.status, "left_only");
  assert.deepEqual(leftOnlyCompare.payload.leftTool, comparisonLeftTools[1]);
  assert.equal(leftOnlyCompare.payload.rightTool, null);
  assert.deepEqual(leftOnlyCompare.payload.diff.removedTools.map(({ name }) => name), ["left-only"]);

  const rightOnlyCompare = await request("/api/tool-catalog/schema-compare?leftServerId=server-1&rightServerId=server-2&toolName=right-only");
  assert.equal(rightOnlyCompare.response.status, 200);
  assert.equal(rightOnlyCompare.payload.status, "right_only");
  assert.equal(rightOnlyCompare.payload.leftTool, null);
  assert.deepEqual(rightOnlyCompare.payload.rightTool, comparisonRightTools[1]);
  assert.deepEqual(rightOnlyCompare.payload.diff.addedTools.map(({ name }) => name), ["right-only"]);

  const notFoundCompare = await request("/api/tool-catalog/schema-compare?leftServerId=server-1&rightServerId=server-2&toolName=missing");
  assert.equal(notFoundCompare.response.status, 200);
  assert.equal(notFoundCompare.payload.status, "not_found");
  assert.equal(notFoundCompare.payload.leftTool, null);
  assert.equal(notFoundCompare.payload.rightTool, null);
  assert.deepEqual(notFoundCompare.payload.diff, {
    addedTools: [],
    removedTools: [],
    parameterChanges: [],
    toolDescriptionChanges: [],
  });

  connected = false;
  const disconnectedCompare = await request("/api/tool-catalog/schema-compare?leftServerId=server-1&rightServerId=server-2&toolName=search");
  assert.equal(disconnectedCompare.response.status, 409);
  connected = true;

  currentTools = [
    {
      name: "search",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" }, limit: { type: "number" }, scope: { type: "string" } },
        required: ["query", "limit"],
      },
    },
    { name: "get", inputSchema: { type: "object", properties: {} } },
  ];
  const diffResult = await request(`/api/tool-catalog/snapshots/${encodeURIComponent(snapshotId)}/diff`);
  assert.equal(diffResult.response.status, 200);
  assert.equal(diffResult.payload.snapshot.id, snapshotId);
  assert.deepEqual(diffResult.payload.diff.addedTools.map(({ name }) => name), ["get"]);
  assert.deepEqual(diffResult.payload.diff.parameterChanges, [
    {
      toolName: "search",
      name: "limit",
      kind: "changed",
      before: { type: "integer", required: false },
      after: { type: "number", required: true },
      changedFields: ["required", "type"],
    },
    { toolName: "search", name: "scope", kind: "added", after: { type: "string", required: false } },
  ]);

  const missingSnapshot = await request("/api/tool-catalog/snapshots/missing/diff");
  assert.equal(missingSnapshot.response.status, 404);

  connected = false;
  const disconnectedDiff = await request(`/api/tool-catalog/snapshots/${encodeURIComponent(snapshotId)}/diff`);
  assert.equal(disconnectedDiff.response.status, 409);
  connected = true;
  failToListTools = true;
  const failedSave = await request("/api/tool-catalog/snapshots", {
    method: "POST",
    body: { serverId: "server-1" },
  });
  assert.equal(failedSave.response.status, 502);
  assert.match(failedSave.payload.error, /MCP list failed/);
  const failedCompare = await request("/api/tool-catalog/schema-compare?leftServerId=server-1&rightServerId=server-2&toolName=search");
  assert.equal(failedCompare.response.status, 502);
  assert.match(failedCompare.payload.error, /MCP list failed/);
  failToListTools = false;

  console.log("工具目录差异 API 测试通过：快照、服务器筛选、schema 比较和错误状态均符合预期。");
} finally {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await rm(storageDirectory, { recursive: true, force: true });
}
