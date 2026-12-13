import assert from 'node:assert/strict';
import { parseServerConfig, serverConfigFingerprint } from '../src/server_import/importer.ts';

const parsedStdio = parseServerConfig(JSON.stringify({
  mcpServers: {
    filesystem: {
      command: 'node',
      args: ['server.mjs', '--readonly'],
      env: { DATA_DIR: '/tmp/data', MODE: 'safe' },
      cwd: '/tmp/project',
    },
    duplicate: {
      command: 'node',
      args: ['server.mjs', '--readonly'],
      env: { MODE: 'safe', DATA_DIR: '/tmp/data' },
      cwd: '/tmp/project',
    },
  },
}));
assert.deepEqual(parsedStdio, [{
  name: 'filesystem',
  transport: 'stdio',
  command: 'node',
  args: ['server.mjs', '--readonly'],
  env: { DATA_DIR: '/tmp/data', MODE: 'safe' },
  cwd: '/tmp/project',
}], 'stdio values are preserved and equivalent entries are de-duplicated');

const parsedHttp = parseServerConfig({
  servers: {
    remote: {
      type: 'http',
      url: 'https://example.test/mcp',
      headers: { Authorization: 'Bearer example', 'X-Tenant': 'demo' },
    },
  },
  inputs: [{ id: 'token' }],
});
assert.deepEqual(parsedHttp, [{
  name: 'remote',
  transport: 'http',
  url: 'https://example.test/mcp',
  headers: { Authorization: 'Bearer example', 'X-Tenant': 'demo' },
}], 'VS Code server entries preserve HTTP URL and string headers');

const first = { name: 'first', transport: 'http', url: 'https://example.test/mcp', headers: { 'X-Tenant': 'demo', Authorization: 'Bearer example' } };
const reordered = { name: 'another name', transport: 'http', url: 'https://example.test/mcp', headers: { authorization: 'Bearer example', 'x-tenant': 'demo' } };
assert.equal(serverConfigFingerprint(first), serverConfigFingerprint(reordered), 'fingerprints ignore display names and key/header casing order');
assert.match(serverConfigFingerprint(parsedStdio[0]), /^sha256:[a-f0-9]{64}$/);

assert.throws(() => parseServerConfig({ mcpServers: { broken: { command: 'node', args: ['ok', 3] } } }), /args.*字符串数组/);
assert.throws(() => parseServerConfig({ mcpServers: { broken: { command: 'node', env: { MODE: true } } } }), /env.*字符串值对象/);
assert.throws(() => parseServerConfig({ servers: { broken: { type: 'sse', url: 'https://example.test' } } }), /仅支持 stdio 和 http/);
assert.throws(() => parseServerConfig({ servers: { broken: { type: 'http', url: 'ftp://example.test' } } }), /HTTP\(S\)/);
assert.throws(() => parseServerConfig({ servers: { broken: { type: 'http', url: 'https://user:pass@example.test' } } }), /无内嵌凭据/);
assert.throws(() => parseServerConfig({ servers: { broken: { type: 'http', url: 'https://example.test', headers: { Authorization: 'Bearer\r\ninjected' } } } }), /headers.*无效/);
assert.throws(() => parseServerConfig('{invalid json'), /有效的 JSON/);

console.log('Server import parser checks passed.');
