import type { ConnectionProfile } from "../connection_playground/router.js";

export type McpClientConfigFormat = "mcpServers" | "servers";

export type McpClientConfigOptions = {
  format?: McpClientConfigFormat;
  connected: boolean;
  serviceAvailable: boolean;
};

export type McpClientConfig = {
  config: Record<string, unknown>;
  json: string;
  hints: string[];
};

type StdioConfig = {
  type?: "stdio";
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
};

type HttpConfig = {
  type: "http";
  url: string;
  headers?: Record<string, string>;
};

const REDACTED_VALUE = "<请在本机填写>";
const SENSITIVE_NAME = /(?:^|[-_])(?:api[-_]?key|key|token|secret|password|passwd|authorization|auth|credential|cookie|signature|sig|access[-_]?token|refresh[-_]?token|client[-_]?secret|private[-_]?key|jwt|code)(?:$|[-_])/i;
const SECRET_VALUE = /^(?:bearer|basic)\s+\S+|^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$|^(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[A-Z0-9]{16})$/i;
const SENSITIVE_ARGUMENT = /^(?:-{1,2}(?:api[-_]?key|key|token|secret|password|passwd|authorization|auth|credential|access[-_]?token|client[-_]?secret|private[-_]?key|header|headers|request[-_]?header)|-H)$/i;
const EMBEDDED_AUTHORIZATION = /\b(bearer|basic)\s+([^\s"'`,;]+)/gi;
const EMBEDDED_ASSIGNMENT = /(^|[^\p{L}\p{N}_-])((?:-{1,2})?[\p{L}][\p{L}\p{N}_-]{0,80})(\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&|]+)/gu;

export function generateMcpClientConfig(
  profile: ConnectionProfile,
  options: McpClientConfigOptions,
): McpClientConfig {
  const name = profileName(profile);
  const hints: string[] = [];
  let server: StdioConfig | HttpConfig;

  if (!isRecord(profile)) throw new Error("连接配置必须是对象。");
  if (profile.transport === "stdio") {
    hints.push("请在目标设备核对启动命令、工作目录和脚本路径；如路径不同，请替换为目标设备上的有效路径。");
    if (typeof profile.command !== "string" || !profile.command.trim()) {
      throw new Error(`stdio 连接“${name}”缺少有效的 command，无法生成客户端配置。`);
    }
    const args = profile.args === undefined ? [] : profile.args;
    if (!Array.isArray(args) || !args.every((argument) => typeof argument === "string")) {
      throw new Error(`stdio 连接“${name}”的 args 必须是字符串数组。`);
    }
    const env = redactRecord(profile.env, `环境变量`, hints);
    server = {
      ...(options.format === "servers" ? { type: "stdio" as const } : {}),
      command: profile.command,
      args: redactArguments(args, hints),
      ...(typeof profile.cwd === "string" && profile.cwd.trim() ? { cwd: profile.cwd } : {}),
      ...(env ? { env } : {}),
    };
  } else if (profile.transport === "http") {
    const url = redactUrl(profile.url, name, hints);
    const headers = redactRecord(profile.headers, `HTTP 请求头`, hints);
    server = {
      type: "http",
      url,
      ...(headers ? { headers } : {}),
    };
  } else {
    throw new Error(`连接“${name}”使用了不支持的传输类型；仅支持 stdio 和 http。`);
  }

  if (!options.connected) {
    hints.push("当前连接尚未连接；导出的配置仅包含保存的连接参数，请确认目标环境能够启动或访问该 MCP 服务。");
  }
  if (!options.serviceAvailable) {
    hints.push("当前 MCP 服务不可用或尚未就绪；请先检查服务器状态，再在目标客户端验证配置。");
  }

  const format = options.format ?? "mcpServers";
  if (format !== "mcpServers" && format !== "servers") {
    throw new Error("配置格式不受支持；请选择 mcpServers 或 servers。");
  }
  const config = format === "mcpServers"
    ? { mcpServers: { [name]: withoutStdioType(server) } }
    : { servers: { [name]: { ...server, type: profile.transport } } };

  return {
    config,
    json: `${JSON.stringify(config, null, 2)}\n`,
    hints: [...new Set(hints)],
  };
}

function profileName(profile: ConnectionProfile): string {
  if (!isRecord(profile) || typeof profile.name !== "string" || !profile.name.trim()) {
    throw new Error("已保存连接缺少有效名称，无法生成客户端配置。");
  }
  return profile.name.trim();
}

function redactRecord(
  value: unknown,
  label: string,
  hints: string[],
): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || !Object.values(value).every((entry) => typeof entry === "string")) {
    throw new Error(`${label}必须是字符串值对象。`);
  }
  let redacted = false;
  const entries = Object.keys(value).sort().map((key) => {
    const entry = value[key] as string;
    const shouldRedact = isSensitiveFieldName(key) || SECRET_VALUE.test(entry.trim()) || looksLikeOpaqueSecret(entry);
    if (shouldRedact) redacted = true;
    return [key, shouldRedact ? placeholderFor(key) : entry] as const;
  });
  if (redacted) {
    hints.push(`已隐藏已保存的${label}值；请在本机或目标客户端中填写真实值。`);
  }
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function placeholderFor(name: string): string {
  const normalized = name.replace(/[^\p{L}\p{N}_-]+/gu, " ").trim();
  return normalized ? `<请在本机填写 ${normalized}>` : REDACTED_VALUE;
}

function redactArguments(argumentsList: string[], hints: string[]): string[] {
  let redactNext = false;
  let redacted = false;
  const result = argumentsList.map((argument) => {
    if (redactNext) {
      redactNext = false;
      redacted = true;
      return REDACTED_VALUE;
    }
    const equals = argument.match(/^(--?(?:api[-_]?key|token|secret|password|passwd|authorization|auth|credential|access[-_]?token|client[-_]?secret|private[-_]?key))=(.*)$/i);
    if (equals) {
      redacted = true;
      return `${equals[1]}=${REDACTED_VALUE}`;
    }
    if (SENSITIVE_ARGUMENT.test(argument)) {
      redactNext = true;
      return argument;
    }
    const embedded = redactEmbeddedArgument(argument);
    if (embedded.changed) redacted = true;
    if (embedded.value !== argument) return embedded.value;
    if (SECRET_VALUE.test(argument.trim()) || looksLikeOpaqueSecret(argument)) {
      redacted = true;
      return REDACTED_VALUE;
    }
    return argument;
  });
  if (redactNext) {
    throw new Error("stdio 参数以敏感字段标记结尾，无法确定需要隐藏的值。");
  }
  if (redacted) hints.push("已将命令参数中疑似令牌或密钥替换为占位符；请在本机确认并填写真实值。");
  return result;
}

function redactEmbeddedArgument(argument: string): { value: string; changed: boolean } {
  let changed = false;
  let value = argument.replace(EMBEDDED_AUTHORIZATION, (_match, scheme: string) => {
    changed = true;
    return `${scheme} ${REDACTED_VALUE}`;
  });
  value = value.replace(EMBEDDED_ASSIGNMENT, (match, boundary: string, key: string, separator: string, rawValue: string) => {
    if (match.includes(REDACTED_VALUE) || !isSensitiveArgumentName(key)) return match;
    changed = true;
    return `${boundary}${key}${separator}${redactedArgumentValue(rawValue)}`;
  });
  return { value, changed };
}

function isSensitiveArgumentName(value: string): boolean {
  return SENSITIVE_NAME.test(value.replace(/^-+/, ""));
}

function redactedArgumentValue(value: string): string {
  if (value.startsWith('"') && value.endsWith('"')) return `"${REDACTED_VALUE}"`;
  if (value.startsWith("'") && value.endsWith("'")) return `'${REDACTED_VALUE}'`;
  return REDACTED_VALUE;
}

function redactUrl(value: unknown, name: string, hints: string[]): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`HTTP 连接“${name}”缺少有效的 url。`);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`HTTP 连接“${name}”的 url 必须是绝对 HTTP(S) 地址。`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`HTTP 连接“${name}”的 url 必须是 HTTP(S) 地址。`);
  }

  let changed = false;
  if (url.username) {
    url.username = "请在本机填写用户名";
    changed = true;
  }
  if (url.password) {
    url.password = "请在本机填写密码";
    changed = true;
  }
  for (const [key, queryValue] of url.searchParams.entries()) {
    if (isSensitiveFieldName(key) || SECRET_VALUE.test(queryValue.trim()) || looksLikeOpaqueSecret(queryValue)) {
      url.searchParams.set(key, placeholderFor(key));
      changed = true;
    }
  }
  if (url.hash) {
    const fragment = decodeURIComponentSafe(url.hash.slice(1));
    const fragmentParams = new URLSearchParams(fragment);
    let fragmentChanged = false;
    for (const [key, fragmentValue] of fragmentParams.entries()) {
      if (isSensitiveFieldName(key) || SECRET_VALUE.test(fragmentValue.trim()) || looksLikeOpaqueSecret(fragmentValue)) {
        fragmentParams.set(key, placeholderFor(key));
        fragmentChanged = true;
      }
    }
    if (fragmentChanged) {
      url.hash = fragmentParams.toString();
      changed = true;
    } else {
      const embedded = redactEmbeddedArgument(fragment);
      if (embedded.changed) {
        url.hash = embedded.value;
        changed = true;
      } else if (SECRET_VALUE.test(fragment.trim()) || looksLikeOpaqueSecret(fragment)) {
        url.hash = REDACTED_VALUE;
        changed = true;
      }
    }
  }
  if (changed) hints.push("已隐藏 HTTP 地址中的凭据或疑似密钥；请在目标客户端本机补全。 ");
  return url.toString();
}

function looksLikeOpaqueSecret(value: string): boolean {
  return value.length >= 28
    && /^[A-Za-z0-9_+\/=.-]+$/.test(value)
    && /[A-Z]/.test(value)
    && /[a-z]/.test(value)
    && /\d/.test(value);
}

function isSensitiveFieldName(value: string): boolean {
  const normalized = value.replace(/^-+/, "");
  return SENSITIVE_NAME.test(normalized)
    || /(?:^|[-_])(?:access|refresh)(?:$|[-_])/i.test(normalized);
}

function decodeURIComponentSafe(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

function withoutStdioType(server: StdioConfig | HttpConfig): StdioConfig | HttpConfig {
  if (server.type === "stdio") {
    const { type: _type, ...stdio } = server;
    return stdio;
  }
  return server;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
