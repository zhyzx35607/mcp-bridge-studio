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

function pythonValue(value: unknown): string {
  if (value === null) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "None";
  if (Array.isArray(value)) return `[${value.map(pythonValue).join(", ")}]`;
  if (typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).map(([key, item]) => `${JSON.stringify(key)}: ${pythonValue(item)}`).join(", ")}}`;
  }
  return "None";
}

function connectionConfig(profile: ConnectionProfile): { python: string; typescript: string; description: string } {
  if (profile.transport === "stdio") {
    const args = safeArgs(profile.args);
    const command = JSON.stringify(safeConnectionText(profile.command));
    const pythonArgs = JSON.stringify(args);
    const tsArgs = JSON.stringify(args, null, 2);
    const cwd = profile.cwd ? safeConnectionText(profile.cwd) : undefined;
    const cwdPython = cwd ? `, cwd=${JSON.stringify(cwd)}` : "";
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
    ? "\n# 原连接 URL 含 Basic Auth；请设置 MCP_AUTH_USERNAME 和 MCP_AUTH_PASSWORD。"
    : "";
  const typescriptBasicAuthNote = endpoint.basicAuth
    ? "\n// 原连接 URL 含 Basic Auth；请设置 MCP_AUTH_USERNAME 和 MCP_AUTH_PASSWORD。"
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
  const pythonHeaders = endpoint.basicAuth ? ", headers=headers" : "";
  const typescriptOptions = endpoint.basicAuth ? ", { requestInit: { headers } }" : "";
  return {
    description: `当前连接：Streamable HTTP；已沿用脱敏后的服务地址与路径${credentialDescription ? `；${credentialDescription}` : "；未导出连接密钥"}。`,
    python: `${pythonCredentialNote}${basicAuthNote}url = ${JSON.stringify(endpoint.url)}\n${pythonAuth}`,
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
  const name = JSON.stringify(input.toolName);
  const args = safeToolArguments(input.arguments) as Record<string, unknown>;
  const connection = connectionConfig(input.profile);
  const pythonArgs = pythonValue(args);
  const tsArgs = JSON.stringify(args, null, 2);

  const pythonConnectionImports = input.profile.transport === "stdio"
    ? "from mcp.client.stdio import stdio_client\nfrom mcp import ClientSession, StdioServerParameters"
    : `from mcp.client.streamable_http import streamable_http_client
from mcp import ClientSession${connection.python.includes("MCP_AUTH_USERNAME") ? "\nimport base64\nimport os\nimport httpx2" : ""}`;
  const pythonConnect = input.profile.transport === "stdio"
    ? `async with stdio_client(server) as (read_stream, write_stream):`
    : connection.python.includes("MCP_AUTH_USERNAME")
      ? `async with httpx2.AsyncClient(headers=headers) as http_client:
        async with streamable_http_client(url, http_client=http_client) as (read_stream, write_stream, _):`
      : `async with streamable_http_client(url) as (read_stream, write_stream, _):`;
  const pythonSessionIndent = input.profile.transport === "http" && connection.python.includes("MCP_AUTH_USERNAME")
    ? "            "
    : "        ";
  const typescriptImports = input.profile.transport === "stdio"
    ? `import { Client } from "@modelcontextprotocol/sdk/client/index.js";\nimport { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";`
    : `import { Client } from "@modelcontextprotocol/sdk/client/index.js";\nimport { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";`;
  const typescriptTransport = connection.typescript;

  return {
    connectionDescription: connection.description,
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
