import { createHash } from "node:crypto";

type JsonObject = Record<string, unknown>;

export type ImportedStdioServer = {
  name: string;
  transport: "stdio";
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
};

export type ImportedHttpServer = {
  name: string;
  transport: "http";
  url: string;
  headers?: Record<string, string>;
};

export type ImportedServerConfig = ImportedStdioServer | ImportedHttpServer;

const HTTP_HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export function parseServerConfig(value: unknown): ImportedServerConfig[] {
  const config = typeof value === "string" ? parseJsonText(value) : value;
  if (!isRecord(config)) throw new Error("MCP 配置必须是 JSON 对象。");

  const sections: Array<{ key: "mcpServers" | "servers"; value: unknown }> = [];
  for (const key of ["mcpServers", "servers"] as const) {
    if (Object.hasOwn(config, key)) sections.push({ key, value: config[key] });
  }
  if (sections.length === 0) throw new Error("配置中未找到 `mcpServers` 或 VS Code `servers`。");

  const imported: ImportedServerConfig[] = [];
  const fingerprints = new Set<string>();
  for (const section of sections) {
    if (!isRecord(section.value)) throw new Error(`配置项 ${section.key} 必须是对象。`);
    for (const [rawName, rawServer] of Object.entries(section.value)) {
      const name = rawName.trim();
      if (!name) throw new Error(`${section.key} 中的服务器名称不能为空。`);
      const server = parseServer(name, rawServer);
      const fingerprint = serverConfigFingerprint(server);
      if (fingerprints.has(fingerprint)) continue;
      fingerprints.add(fingerprint);
      imported.push(server);
    }
  }
  if (imported.length === 0) throw new Error("配置中没有可导入的 MCP 服务器。");
  return imported;
}

export function serverConfigFingerprint(server: ImportedServerConfig): string {
  const normalized = server.transport === "stdio"
    ? {
        transport: server.transport,
        command: server.command,
        args: server.args,
        ...(server.cwd !== undefined ? { cwd: server.cwd } : {}),
        ...(server.env !== undefined ? { env: sortedRecord(server.env) } : {}),
      }
    : {
        transport: server.transport,
        url: server.url,
        ...(server.headers !== undefined ? { headers: sortedRecord(server.headers, true) } : {}),
      };
  return `sha256:${createHash("sha256").update(JSON.stringify(normalized)).digest("hex")}`;
}

function parseJsonText(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new Error("输入不是有效的 JSON MCP 配置。");
  }
}

function parseServer(name: string, value: unknown): ImportedServerConfig {
  if (!isRecord(value)) throw new Error(`MCP 服务器 “${name}” 必须是对象。`);

  const declaredType = value.type ?? value.transport;
  let transport: "stdio" | "http";
  if (declaredType === undefined) {
    if (typeof value.command === "string" && value.url === undefined) transport = "stdio";
    else if (typeof value.url === "string" && value.command === undefined) transport = "http";
    else throw new Error(`MCP 服务器 “${name}” 必须指定 stdio command 或 HTTP url。`);
  } else if (declaredType === "stdio" || declaredType === "http") {
    transport = declaredType;
  } else {
    throw new Error(`MCP 服务器 “${name}” 使用了不支持的传输类型；仅支持 stdio 和 http。`);
  }

  if (transport === "stdio") {
    if (typeof value.command !== "string" || !value.command.trim()) {
      throw new Error(`stdio 服务器 “${name}” 缺少有效的 command。`);
    }
    const args = value.args === undefined ? [] : value.args;
    if (!Array.isArray(args) || !args.every((argument) => typeof argument === "string")) {
      throw new Error(`stdio 服务器 “${name}” 的 args 必须是字符串数组。`);
    }
    if (value.cwd !== undefined && (typeof value.cwd !== "string" || !value.cwd.trim())) {
      throw new Error(`stdio 服务器 “${name}” 的 cwd 必须是非空路径。`);
    }
    const env = value.env === undefined ? undefined : stringRecord(value.env, `stdio 服务器 “${name}” 的 env`);
    if (env && Object.keys(env).some((key) => !key || key.includes("=") || key.includes("\0") || env[key].includes("\0"))) {
      throw new Error(`stdio 服务器 “${name}” 的 env 包含无效环境变量。`);
    }
    return {
      name,
      transport: "stdio",
      command: value.command,
      args: [...args],
      ...(env && Object.keys(env).length > 0 ? { env } : {}),
      ...(typeof value.cwd === "string" ? { cwd: value.cwd } : {}),
    };
  }

  if (typeof value.url !== "string") throw new Error(`HTTP 服务器 “${name}” 缺少有效的 url。`);
  let url: URL;
  try {
    url = new URL(value.url);
  } catch {
    throw new Error(`HTTP 服务器 “${name}” 的 url 必须是绝对 HTTP(S) 地址。`);
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
    throw new Error(`HTTP 服务器 “${name}” 的 url 必须是无内嵌凭据的 HTTP(S) 地址。`);
  }
  const headers = value.headers === undefined ? undefined : stringRecord(value.headers, `HTTP 服务器 “${name}” 的 headers`);
  if (headers) {
    const seenNames = new Set<string>();
    for (const [headerName, headerValue] of Object.entries(headers)) {
      const lowerName = headerName.toLowerCase();
      if (!HTTP_HEADER_NAME.test(headerName) || /[\r\n]/.test(headerValue) || seenNames.has(lowerName)) {
        throw new Error(`HTTP 服务器 “${name}” 的 headers 包含无效或重复的请求头。`);
      }
      seenNames.add(lowerName);
    }
  }
  return {
    name,
    transport: "http",
    url: url.toString(),
    ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
  };
}

function stringRecord(value: unknown, fieldName: string): Record<string, string> {
  if (!isRecord(value) || !Object.values(value).every((entry) => typeof entry === "string")) {
    throw new Error(`${fieldName} 必须是字符串值对象。`);
  }
  return Object.fromEntries(Object.entries(value) as Array<[string, string]>);
}

function sortedRecord(value: Record<string, string>, lowercaseKeys = false): Record<string, string> {
  const entries = Object.entries(value).map(([key, entry]) => [lowercaseKeys ? key.toLowerCase() : key, entry] as const);
  entries.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  return Object.fromEntries(entries);
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
