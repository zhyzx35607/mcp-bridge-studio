import assert from 'node:assert/strict';
import test from 'node:test';
import { buildToolCallMarkdown } from '../public/tool-call-markdown.js';

test('exports service, tool, input, and successful result as Markdown', () => {
  const markdown = buildToolCallMarkdown({
    serviceName: '示例服务',
    toolName: 'echo',
    input: { text: '你好' },
    result: { structuredContent: { echoed: '你好' } },
  });

  assert.match(markdown, /服务："示例服务"/);
  assert.match(markdown, /工具："echo"/);
  assert.match(markdown, /## 输入/);
  assert.match(markdown, /## 结果/);
  assert.match(markdown, /"echoed": "你好"/);
});

test('redacts credential fields and ignores connection configuration', () => {
  const markdown = buildToolCallMarkdown({
    serviceName: '本地服务',
    toolName: 'submit',
    input: {
      apiKey: 'INPUT_SECRET',
      nested: { access_token: 'TOKEN_SECRET', signingKey: 'SIGNING_SECRET', safe: 'visible' },
      auth: 'AUTH_SECRET',
      passphrase: 'PASSPHRASE_SECRET',
    },
    result: { password: 'RESULT_SECRET', safe: true },
    url: 'http://example.test/mcp?token=CONNECTION_SECRET',
    headers: { Authorization: 'CONNECTION_SECRET' },
  });

  assert.doesNotMatch(markdown, /INPUT_SECRET|TOKEN_SECRET|SIGNING_SECRET|AUTH_SECRET|PASSPHRASE_SECRET|RESULT_SECRET|CONNECTION_SECRET|example\.test/);
  assert.equal((markdown.match(/\[已隐藏\]/g) || []).length, 6);
  assert.match(markdown, /"safe": "visible"/);
});

test('records MCP tool errors and call failures distinctly', () => {
  const toolError = buildToolCallMarkdown({
    serviceName: '示例服务',
    toolName: 'intentional_error',
    input: {},
    result: { isError: true, content: [{ type: 'text', text: '工具错误' }] },
  });
  const callError = buildToolCallMarkdown({
    serviceName: '示例服务',
    toolName: 'unavailable',
    input: { query: 'x' },
    error: '连接已断开',
  });

  assert.match(toolError, /## 工具错误结果/);
  assert.match(toolError, /工具错误/);
  assert.match(callError, /## 调用错误/);
  assert.match(callError, /连接已断开/);
});

test('uses a longer fence when serialized content contains backticks', () => {
  const markdown = buildToolCallMarkdown({
    serviceName: '服务',
    toolName: 'echo',
    input: { text: '```json\nnot a closing fence' },
    result: { text: 'ok' },
  });

  assert.match(markdown, /````json/);
  assert.match(markdown, /```json\\nnot a closing fence/);
});
