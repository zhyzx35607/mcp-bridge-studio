const sensitiveParts = new Set([
  'accesskey',
  'accesstoken',
  'apikey',
  'auth',
  'authorization',
  'bearer',
  'cookie',
  'setcookie',
  'clientsecret',
  'credential',
  'credentials',
  'password',
  'passwd',
  'passphrase',
  'privatekey',
  'proxyauthorization',
  'refreshtoken',
  'secret',
  'signature',
  'token',
]);

function isSensitiveKey(key) {
  const words = String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const normalized = words.join('');
  return words.some((word) => word === 'key' || sensitiveParts.has(word))
    || [...sensitiveParts].some((part) => normalized === part || normalized.endsWith(part));
}

function redactCredentials(value) {
  if (Array.isArray(value)) return value.map(redactCredentials);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
      key,
      isSensitiveKey(key) ? '[已隐藏]' : redactCredentials(entry),
    ]));
  }
  return value;
}

function longestBacktickRun(value) {
  return Math.max(0, ...String(value).match(/`+/g)?.map((run) => run.length) ?? []);
}

function codeFence(value) {
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(value) + 1));
  return `${fence}json\n${value}\n${fence}`;
}

function json(value) {
  const serialized = JSON.stringify(redactCredentials(value), null, 2);
  return serialized === undefined ? 'null' : serialized;
}

export function buildToolCallMarkdown({ serviceName, toolName, input, result, error }) {
  const lines = [
    '# MCP 工具调用记录',
    '',
    `- 服务：${JSON.stringify(String(serviceName || '未命名服务'))}`,
    `- 工具：${JSON.stringify(String(toolName || '未命名工具'))}`,
    '',
    '## 输入',
    '',
    codeFence(json(input ?? {})),
    '',
  ];

  if (error) {
    lines.push('## 调用错误', '', codeFence(json(String(error))));
  } else if (result?.isError === true) {
    lines.push('## 工具错误结果', '', codeFence(json(result)));
  } else {
    lines.push('## 结果', '', codeFence(json(result ?? null)));
  }

  return `${lines.join('\n')}\n`;
}
