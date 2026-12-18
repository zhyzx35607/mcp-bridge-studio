import type { ConnectionProfile } from "../connection_playground/router.js";

type ToolSnippetInput = {
  toolName: string;
  arguments: Record<string, unknown>;
  profile: ConnectionProfile;
};

export type ToolSnippets = {
  python: string;
  typescript: string;
  connectionDescription: string;
  nodejs?: string;
  nodejsUnsupportedReason?: string;
};

const secretNames = new Set([
  "token", "secret", "password", "passwd", "key", "apikey", "auth", "authorization", "bearer",
  "credential", "cookie", "signature", "sig", "session",
]);
const secretPlaceholder = "<填写连接凭据>";
const optionPattern = /^--?[a-z][a-z0-9-]*(?:=.*)?$/i;
const headerPattern = /^(\s*([a-z][a-z0-9-]*)(\s*:\s*))/i;

function isSecretName(value: string): boolean {
  const normalized = value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  const words = normalized.split("_");
  return words.some((word) => secretNames.has(word)) || secretNames.has(normalized.replaceAll("_", ""));
}

function safeConnectionText(value: string): string {
  return value
    .replace(/https?:\/\/[^\s<>"']+/gi, "<填写连接 URL>")
    .replace(/(^|[=,;\s])([a-z_][a-z0-9_.-]*)(\s*=\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
      (match, boundary: string, key: string, assignment: string, value: string) =>
        `${boundary}${key}${assignment}${isSecretName(key) ? secretPlaceholder : value}`)
    .replace(/\bBearer\s+[^\s,;"']+/gi, `Bearer ${secretPlaceholder}`)
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9_-]{12,})\b/gi, secretPlaceholder);
}

function safeHeader(value: string): string {
  const match = value.match(headerPattern);
  return match && isSecretName(match[2]) ? `${match[1]}${secretPlaceholder}` : safeConnectionText(value);
}

function safeArgs(args: string[]): string[] {
  const result: string[] = [];
  let redactNext = false;
  let redactHeaderNext = false;
  for (const arg of args) {
    if (redactNext) {
      if (!optionPattern.test(arg)) {
        result.push(secretPlaceholder);
        redactNext = false;
        continue;
      }
    }
    if (redactHeaderNext && !optionPattern.test(arg)) {
      result.push(safeHeader(arg));
      redactHeaderNext = false;
      continue;
    }
    redactHeaderNext = false;

    const equals = arg.indexOf("=");
    if (equals > 0 && isSecretName(arg.slice(0, equals))) {
      result.push(`${arg.slice(0, equals)}=${secretPlaceholder}`);
    } else if (equals > 0 && /^(?:--header|-H)$/i.test(arg.slice(0, equals))) {
      result.push(`${arg.slice(0, equals)}=${safeHeader(arg.slice(equals + 1))}`);
    } else if (/^-H(.+)$/i.test(arg)) {
      const [, header] = arg.match(/^-H(.+)$/i)!;
      result.push(`-H${safeHeader(header)}`);
    } else if (/^(?:--header|-H)$/i.test(arg)) {
      result.push(arg);
      redactHeaderNext = true;
    } else if (equals > 0) {
      result.push(safeConnectionText(arg.slice(0, equals + 1)) + safeConnectionText(arg.slice(equals + 1)));
    } else if (isSecretName(arg)) {
      result.push(arg);
      redactNext = true;
    } else if (headerPattern.test(arg)) {
      result.push(safeHeader(arg));
    } else {
      result.push(safeConnectionText(arg));
    }
  }
  return result;
}

function safeToolArguments(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeToolArguments);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
    key,
    isSecretName(key) ? "<填写工具参数>" : safeToolArguments(item),
  ]));
}

function pythonString(value: string): string {
  // JSON string escaping is also valid in Python; escape Unicode line separators
  // explicitly so server-supplied names and arguments cannot break the source.
  return JSON.stringify(value).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

function javascriptString(value: string): string {
  return JSON.stringify(value).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

function pythonValue(value: unknown): string {
  if (value === null) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "string") return pythonString(value);
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "None";
  if (Array.isArray(value)) return `[${value.map(pythonValue).join(", ")}]`;
  if (typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).map(([key, item]) => `${pythonString(key)}: ${pythonValue(item)}`).join(", ")}}`;
  }
  return "None";
}

function environmentSuffix(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase() || "VALUE";
}

function uniqueEnvironmentName(prefix: string, value: string, used: Set<string>): string {
  const base = `${prefix}_${environmentSuffix(value)}`;
  let name = base;
  let suffix = 2;
  while (used.has(name)) name = `${base}_${suffix++}`;
  used.add(name);
  return name;
}

function nodejsSnippet(input: ToolSnippetInput, safeArgs: Record<string, unknown>): Pick<ToolSnippets, "nodejs" | "nodejsUnsupportedReason"> {
  if (input.profile.transport !== "http") {
    return {
      nodejsUnsupportedReason: "Node.js 示例目前仅支持 Streamable HTTP；当前连接为 stdio，无法由该示例复现启动命令和环境配置。",
    };
  }

  const endpoint = safeHttpEndpoint(input.profile.url);
  const sourceUrl = new URL(input.profile.url);
  const baseUrl = new URL(endpoint.url);
  baseUrl.search = "";
  baseUrl.hash = "";

  const headers = Object.entries(input.profile.headers ?? {});
  const seenHeaders = new Set<string>();
  for (const [name, value] of headers) {
    const normalizedName = name.toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[\r\n]/.test(value) || seenHeaders.has(normalizedName)) {
      return {
        nodejsUnsupportedReason: "Node.js 示例无法复现当前 HTTP 配置：请求头名称或值格式无效。",
      };
    }
    seenHeaders.add(normalizedName);
  }
  if (endpoint.basicAuth && seenHeaders.has("authorization")) {
    return {
      nodejsUnsupportedReason: "Node.js 示例无法复现当前 HTTP 配置：URL Basic Auth 与 Authorization 请求头同时存在。",
    };
  }

  const usedQueryEnvironmentNames = new Set<string>();
  const queryParameters = [...sourceUrl.searchParams.keys()].map((name) => ({
    name,
    environmentName: uniqueEnvironmentName("MCP_QUERY", name, usedQueryEnvironmentNames),
  }));
  const headerEnvironmentNames = new Set<string>();
  const headerAssignments = headers.map(([name]) => ({
    name,
    environmentName: uniqueEnvironmentName("MCP_HEADER", name, headerEnvironmentNames),
  }));
  const queryCode = queryParameters.length
    ? `const queryParameters = ${JSON.stringify(queryParameters.map(({ name, environmentName }) => [name, environmentName]), null, 2)};\nfor (const [name, environmentName] of queryParameters) {\n  url.searchParams.append(name, requiredEnv(environmentName));\n}`
    : "";
  const authCode = endpoint.basicAuth
    ? `const authUsername = requiredEnv("MCP_AUTH_USERNAME");\nconst authPassword = requiredEnv("MCP_AUTH_PASSWORD");\nheaders.set("Authorization", "Basic " + Buffer.from(authUsername + ":" + authPassword).toString("base64"));\n`
    : "";
  const headerCode = headerAssignments.map(({ name, environmentName }) =>
    `headers.set(${javascriptString(name)}, requiredEnv(${javascriptString(environmentName)}));`).join("\n");
  const requestOptions = endpoint.basicAuth || headerAssignments.length
    ? ", { requestInit: { headers } }"
    : "";
  const safeToolName = javascriptString(input.toolName);
  const nodeArguments = JSON.stringify(safeArgs, null, 2);

  return {
    nodejs: `// Install dependency: npm install @modelcontextprotocol/sdk
// Required environment variables are read before connecting; set each named below.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

function requiredEnv(name) {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error("Missing required environment variable: " + name);
  }
  return value;
}

const url = new URL(${javascriptString(baseUrl.toString())});
${queryCode ? `${queryCode}\n` : ""}const headers = new Headers();
${authCode}${headerCode ? `${headerCode}\n` : ""}
const client = new Client({ name: "mcp-client", version: "1.0.0" });
const transport = new StreamableHTTPClientTransport(url${requestOptions});

try {
  await client.connect(transport);
  const result = await client.callTool({ name: ${safeToolName}, arguments: ${nodeArguments} });
  console.log(JSON.stringify(result, null, 2));
} finally {
  await client.close();
}`,
  };
}

function connectionConfig(profile: ConnectionProfile): { python: string; typescript: string; description: string } {
  if (profile.transport === "stdio") {
    const args = safeArgs(profile.args);
    const command = pythonString(safeConnectionText(profile.command));
    const pythonArgs = JSON.stringify(args);
    const tsArgs = JSON.stringify(args, null, 2);
    const cwd = profile.cwd ? safeConnectionText(profile.cwd) : undefined;
    const cwdPython = cwd ? `, cwd=${pythonString(cwd)}` : "";
    const cwdTs = cwd ? `, cwd: ${JSON.stringify(cwd)}` : "";
    return {
      description: "当前连接：stdio；启动命令已沿用，凭据参数已替换为填写占位符。",
      python: `server = StdioServerParameters(command=${command}, args=${pythonArgs}${cwdPython})`,
      typescript: `const transport = new StdioClientTransport({\n  command: ${command},\n  args: ${tsArgs}${cwdTs}\n});`,
    };
  }
  const endpoint = safeHttpEndpoint(profile.url);
  const pythonCredentialNote = endpoint.credentialParameters.length
    ? `# 连接凭据参数已替换为 <填写连接凭据>，请填写当前服务所需的实际值。\n`
    : "";
  const typescriptCredentialNote = endpoint.credentialParameters.length
    ? `// 连接凭据参数已替换为 <填写连接凭据>，请填写当前服务所需的实际值。\n`
    : "";
  const basicAuthNote = endpoint.basicAuth
    ? "\n# 原连接 URL 含 Basic Auth；请设置 MCP_AUTH_USERNAME 和 MCP_AUTH_PASSWORD。\n"
    : "";
  const typescriptBasicAuthNote = endpoint.basicAuth
    ? "\n// 原连接 URL 含 Basic Auth；请设置 MCP_AUTH_USERNAME 和 MCP_AUTH_PASSWORD。\n"
    : "";
  const credentialDescription = [
    endpoint.credentialParameters.length
      ? `凭据参数 ${endpoint.credentialParameters.join("、")} 已替换为填写占位符`
      : "",
    endpoint.basicAuth ? "原 URL 的 Basic Auth 凭据已移除，请设置 MCP_AUTH_USERNAME 和 MCP_AUTH_PASSWORD" : "",
  ].filter(Boolean).join("；");
  const pythonAuth = endpoint.basicAuth
    ? `headers = {}
auth_username = os.getenv("MCP_AUTH_USERNAME")
auth_password = os.getenv("MCP_AUTH_PASSWORD")
if auth_username is not None and auth_password is not None:
    headers["Authorization"] = "Basic " + base64.b64encode(f"{auth_username}:{auth_password}".encode()).decode()
`
    : "";
  const typescriptAuth = endpoint.basicAuth
    ? `const headers: Record<string, string> = {};
const authUsername = process.env.MCP_AUTH_USERNAME;
const authPassword = process.env.MCP_AUTH_PASSWORD;
if (authUsername !== undefined && authPassword !== undefined) {
  headers.Authorization = "Basic " + Buffer.from(authUsername + ":" + authPassword).toString("base64");
}
`
    : "";
  const typescriptOptions = endpoint.basicAuth ? ", { requestInit: { headers } }" : "";
  return {
    description: `当前连接：Streamable HTTP；已沿用脱敏后的服务地址与路径${credentialDescription ? `；${credentialDescription}` : "；未导出连接密钥"}。`,
    python: `${pythonCredentialNote}${basicAuthNote}url = ${pythonString(endpoint.url)}\n${pythonAuth}`,
    typescript: `${typescriptCredentialNote}${typescriptBasicAuthNote}const url = new URL(${JSON.stringify(endpoint.url)});\n${typescriptAuth}const transport = new StreamableHTTPClientTransport(url${typescriptOptions});`,
  };
}

function safeHttpEndpoint(value: string): { url: string; credentialParameters: string[]; basicAuth: boolean } {
  const endpoint = new URL(value);
  const basicAuth = Boolean(endpoint.username || endpoint.password);
  endpoint.username = "";
  endpoint.password = "";
  endpoint.hash = "";

  const credentialParameters: string[] = [];
  const parameters = [...endpoint.searchParams.entries()].map(([name, parameterValue]) => {
    if (!isSecretName(name)) return [name, parameterValue] as const;
    credentialParameters.push(name);
    return [name, secretPlaceholder] as const;
  });
  endpoint.search = "";
  for (const [name, parameterValue] of parameters) endpoint.searchParams.append(name, parameterValue);

  const encodedPlaceholder = encodeURIComponent(secretPlaceholder);
  return {
    url: endpoint.toString().replaceAll(encodedPlaceholder, secretPlaceholder),
    credentialParameters,
    basicAuth,
  };
}

export function generateToolSnippets(input: ToolSnippetInput): ToolSnippets {
  const name = pythonString(input.toolName);
  const args = safeToolArguments(input.arguments) as Record<string, unknown>;
  const connection = connectionConfig(input.profile);
  const nodejs = nodejsSnippet(input, args);
  const pythonArgs = pythonValue(args);
  const tsArgs = JSON.stringify(args, null, 2);

  const pythonConnectionImports = input.profile.transport === "stdio"
    ? "from mcp.client.stdio import stdio_client\nfrom mcp import ClientSession, StdioServerParameters"
    : `from mcp.client.streamable_http import streamablehttp_client
from mcp import ClientSession${connection.python.includes("MCP_AUTH_USERNAME") ? "\nimport base64\nimport os" : ""}`;
  const pythonConnect = input.profile.transport === "stdio"
    ? `async with stdio_client(server) as (read_stream, write_stream):`
    : connection.python.includes("MCP_AUTH_USERNAME")
      ? `async with streamablehttp_client(url, headers=headers) as (read_stream, write_stream, _):`
      : `async with streamablehttp_client(url) as (read_stream, write_stream, _):`;
  const pythonSessionIndent = "        ";
  const typescriptImports = input.profile.transport === "stdio"
    ? `import { Client } from "@modelcontextprotocol/sdk/client/index.js";\nimport { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";`
    : `import { Client } from "@modelcontextprotocol/sdk/client/index.js";\nimport { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";`;
  const typescriptTransport = connection.typescript;

  return {
    connectionDescription: connection.description,
    ...nodejs,
    python: `# 安装依赖：pip install "mcp[cli]"
import asyncio
${pythonConnectionImports}

${connection.python}

async def main():
    ${pythonConnect}
${pythonSessionIndent}async with ClientSession(read_stream, write_stream) as session:
${pythonSessionIndent}    await session.initialize()
${pythonSessionIndent}    # 修改这里的参数后即可复用本次调用。
${pythonSessionIndent}    result = await session.call_tool(${name}, arguments=${pythonArgs})
${pythonSessionIndent}    print(result)

asyncio.run(main())`,
    typescript: `// 安装依赖：npm install @modelcontextprotocol/sdk
${typescriptImports}

const client = new Client({ name: "mcp-client", version: "1.0.0" });
${typescriptTransport}

try {
  await client.connect(transport);
  // 修改这里的参数后即可复用本次调用。
  const result = await client.callTool({ name: ${name}, arguments: ${tsArgs} });
  console.log(result);
} finally {
  await client.close();
}`,
  };
}
