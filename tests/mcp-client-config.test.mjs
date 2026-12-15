import assert from "node:assert/strict";
import { generateMcpClientConfig } from "../src/mcp_client_config/generator.ts";

const stdioProfile = {
  id: "local-server",
  name: "  Local tools  ",
  transport: "stdio",
  command: "node",
  args: ["server.mjs", "--api-key", "cli-secret-value", "--key", "generic-key-secret", "--apikey", "no-separator-secret", "--key=inline-generic-secret", "--mode=safe", "--password=inline-secret"],
  cwd: "/work/project",
  env: { MCP_API_TOKEN: "env-secret-value", MCP_KEY: "generic-env-key-secret", APIKEY: "no-separator-env-secret", MODE: "safe", CUSTOM_HINT: "sk-1234567890abcdef" },
};

const stdioExport = generateMcpClientConfig(stdioProfile, {
  connected: true,
  serviceAvailable: true,
});
const stdioServer = stdioExport.config.mcpServers["Local tools"];
assert.deepEqual(stdioServer, {
  command: "node",
  args: ["server.mjs", "--api-key", "<请在本机填写>", "--key", "<请在本机填写>", "--apikey", "<请在本机填写>", "--key=<请在本机填写>", "--mode=safe", "--password=<请在本机填写>"],
  cwd: "/work/project",
  env: {
    MCP_API_TOKEN: "<请在本机填写 MCP_API_TOKEN>",
    CUSTOM_HINT: "<请在本机填写 CUSTOM_HINT>",
    MCP_KEY: "<请在本机填写 MCP_KEY>",
    APIKEY: "<请在本机填写 APIKEY>",
    MODE: "safe",
  },
});
assert.equal("type" in stdioServer, false, "mcpServers uses the stdio shape without a type field");
assert.match(stdioExport.json, /"mcpServers"/);
assert.ok(stdioExport.hints.length > 0, "redacted values produce a user-facing hint");
assert.ok(stdioExport.hints.some((hint) => hint.includes("工作目录和脚本路径")), "stdio export asks users to verify paths on the target machine");
for (const secret of ["env-secret-value", "generic-env-key-secret", "no-separator-env-secret", "cli-secret-value", "generic-key-secret", "no-separator-secret", "inline-generic-secret", "inline-secret"]) {
  assert.equal(stdioExport.json.includes(secret), false, `stdio export does not expose ${secret}`);
}

const vscodeStdio = generateMcpClientConfig(stdioProfile, {
  format: "servers",
  connected: true,
  serviceAvailable: true,
});
assert.equal(vscodeStdio.config.servers["Local tools"].type, "stdio");
assert.deepEqual(vscodeStdio.config.servers["Local tools"].args, stdioServer.args);

const httpExport = generateMcpClientConfig({
  id: "remote-server",
  name: "Remote API",
  transport: "http",
  url: "https://alice:p%40ss@example.test/mcp?tenant=demo&api_key=query-secret&key=generic-query-secret#access_token=fragment-secret&state=keep",
  headers: { Authorization: "Bearer header-secret", "X-Tenant": "tenant-demo", "X-Trace": "AbCdEfgh1234567890AbCdEfgh123456" },
}, {
  format: "servers",
  connected: false,
  serviceAvailable: false,
});
const httpServer = httpExport.config.servers["Remote API"];
assert.equal(httpServer.type, "http");
const safeUrl = new URL(httpServer.url);
assert.equal(decodeURIComponent(safeUrl.username), "请在本机填写用户名");
assert.equal(decodeURIComponent(safeUrl.password), "请在本机填写密码");
assert.equal(safeUrl.searchParams.get("tenant"), "demo");
assert.equal(safeUrl.searchParams.get("api_key"), "<请在本机填写 api_key>");
assert.equal(safeUrl.searchParams.get("key"), "<请在本机填写 key>");
const safeFragment = new URLSearchParams(safeUrl.hash.slice(1));
assert.equal(safeFragment.get("access_token"), "<请在本机填写 access_token>");
assert.equal(safeFragment.get("state"), "keep");
assert.equal(httpServer.headers.Authorization, "<请在本机填写 Authorization>");
assert.equal(httpServer.headers["X-Tenant"], "tenant-demo");
assert.equal(httpServer.headers["X-Trace"], "<请在本机填写 X-Trace>");
assert.ok(httpExport.hints.some((hint) => hint.includes("尚未连接")));
assert.ok(httpExport.hints.some((hint) => hint.includes("不可用")));
for (const secret of ["alice", "p%40ss", "query-secret", "generic-query-secret", "fragment-secret", "header-secret", "AbCdEfgh1234567890AbCdEfgh123456"]) {
  assert.equal(httpExport.json.includes(secret), false, `HTTP export does not expose ${secret}`);
}

const stdioWithoutArgs = generateMcpClientConfig({
  ...stdioProfile,
  args: undefined,
}, { connected: true, serviceAvailable: true });
assert.deepEqual(stdioWithoutArgs.config.mcpServers["Local tools"].args, [], "missing stdio args default to an empty array");

assert.throws(() => generateMcpClientConfig({
  ...stdioProfile,
  args: ["server.mjs", 3],
}, { connected: true, serviceAvailable: true }), /args 必须是字符串数组/);
assert.throws(() => generateMcpClientConfig({
  ...stdioProfile,
  command: " ",
}, { connected: true, serviceAvailable: true }), /缺少有效的 command/);
assert.throws(() => generateMcpClientConfig({
  ...stdioProfile,
  args: ["--token"],
}, { connected: true, serviceAvailable: true }), /以敏感字段标记结尾/);
assert.throws(() => generateMcpClientConfig({
  id: "bad-http",
  name: "Bad HTTP",
  transport: "http",
  url: "ftp://example.test/mcp",
}, { connected: true, serviceAvailable: true }), /HTTP\(S\)/);
assert.throws(() => generateMcpClientConfig(stdioProfile, {
  format: "unsupported",
  connected: true,
  serviceAvailable: true,
}), /配置格式不受支持/);

console.log("MCP client config generator checks passed.");
