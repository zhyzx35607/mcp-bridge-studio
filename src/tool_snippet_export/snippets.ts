import type { ConnectionProfile } from "../connection_playground/router.js";

export type ToolSnippets = {
  connection: string;
  python: string;
  typescript: string;
};

const credentialPlaceholder = "<请自行填写凭据>";
const credentialKeyPattern = /(?:^|[^a-z0-9])(?:api[_-]?key|access[_-]?key|key|token|secret|password|passwd|credential|authorization|auth|bearer|signature|sig)(?:$|[^a-z0-9])/i;
const credentialKeySource = "(?:api[_-]?key|access[_-]?key|key|token|secret|password|passwd|credential|authorization|auth|bearer|signature|sig)";

/** 生成可复制的工具调用示例，并从连接配置中隐藏可识别的凭据。 */
export function generateToolSnippets(
  toolName: string,
  argumentsObject: Record<string, unknown>,
  profile: ConnectionProfile,
): ToolSnippets {
  const serializedArguments = JSON.stringify(argumentsObject, null, 2);
  const pythonArguments = JSON.stringify(JSON.stringify(argumentsObject));
  const pythonCall = `tool_name = ${JSON.stringify(toolName)}\narguments = json.loads(${pythonArguments})`;

  if (profile.transport === "stdio") {
    const sanitized = sanitizeStdioArgs(profile.args);
    const command = sanitizeArgument(profile.command);
    const cwd = profile.cwd ? sanitizeArgument(profile.cwd) : undefined;
    sanitized.redacted ||= command.redacted || Boolean(cwd?.redacted);
    const renderedArgs = JSON.stringify(sanitized.args);
    const cwdPython = cwd ? `,\n    cwd=${JSON.stringify(cwd.value)}` : "";
    const cwdTypeScript = cwd ? `\n  cwd: ${JSON.stringify(cwd.value)},` : "";
    const pythonSetupNote = sanitized.redacted
      ? `# 已隐藏连接配置中的凭据，请将 ${credentialPlaceholder} 替换为实际值。\n`
      : "";
    const typescriptSetupNote = sanitized.redacted
      ? `// 已隐藏连接配置中的凭据，请将 ${credentialPlaceholder} 替换为实际值。\n`
      : "";

    return {
      connection: `连接方式：本地 stdio\n启动命令：${command.value}\n参数：${JSON.stringify(sanitized.args)}${cwd ? `\n工作目录：${cwd.value}` : ""}${sanitized.redacted ? `\n凭据占位符：${credentialPlaceholder}` : ""}`,
      python: `${pythonSetupNote}# 当前连接方式：本地 stdio。需要安装 Python MCP SDK（pip install mcp）。
import asyncio
import json
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

server = StdioServerParameters(
    command=${JSON.stringify(command.value)},
    args=${renderedArgs}${cwdPython},
)

async def main():
    async with stdio_client(server) as (read_stream, write_stream):
        async with ClientSession(read_stream, write_stream) as session:
            await session.initialize()
            ${pythonCall.replace("\n", "\n            ")}
            result = await session.call_tool(name=tool_name, arguments=arguments)
            print(result)

asyncio.run(main())
`,
      typescript: `${typescriptSetupNote}// 当前连接方式：本地 stdio。需要安装 TypeScript MCP SDK（npm install @modelcontextprotocol/sdk）。
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "mcp-tool-example", version: "1.0.0" });
const transport = new StdioClientTransport({
  command: ${JSON.stringify(command.value)},
  args: ${renderedArgs},${cwdTypeScript}
});

await client.connect(transport);
try {
  const toolName = ${JSON.stringify(toolName)};
  const argumentsObject = ${serializedArguments};
  const result = await client.callTool({ name: toolName, arguments: argumentsObject });
  console.dir(result, { depth: null });
} finally {
  await client.close();
  await transport.close();
}
`,
    };
  }

  const endpoint = safeHttpEndpoint(profile.url);
  const pythonEndpointSetup = endpoint.credentialParameters.length
    ? `# URL 中的凭据参数已替换为占位符，请填写实际值。
from urllib.parse import urlencode
endpoint = ${JSON.stringify(endpoint.url)}
endpoint += ("&" if "?" in endpoint else "?") + urlencode(${JSON.stringify(endpoint.credentialParameters.map((name) => [name, credentialPlaceholder]))})
`
    : `endpoint = ${JSON.stringify(endpoint.url)}
`;
  const typescriptEndpointSetup = endpoint.credentialParameters.length
    ? `// URL 中的凭据参数已替换为占位符，请填写实际值。
const endpoint = new URL(${JSON.stringify(endpoint.url)});
${endpoint.credentialParameters.map((name) => `endpoint.searchParams.append(${JSON.stringify(name)}, ${JSON.stringify(credentialPlaceholder)});`).join("\n")}
`
    : `const endpoint = new URL(${JSON.stringify(endpoint.url)});
`;
  const pythonBasicAuthSetup = endpoint.basicAuth
    ? `# 原连接地址包含 Basic 认证，请设置 MCP_AUTH_USERNAME 与 MCP_AUTH_PASSWORD。
auth_username = os.getenv("MCP_AUTH_USERNAME")
auth_password = os.getenv("MCP_AUTH_PASSWORD")
if auth_username is not None and auth_password is not None:
    import base64
    credentials = base64.b64encode(f"{auth_username}:{auth_password}".encode()).decode()
    headers["Authorization"] = f"Basic {credentials}"
`
    : "";
  const typescriptBasicAuthSetup = endpoint.basicAuth
    ? `// 原连接地址包含 Basic 认证，请设置 MCP_AUTH_USERNAME 与 MCP_AUTH_PASSWORD。
const authUsername = process.env.MCP_AUTH_USERNAME;
const authPassword = process.env.MCP_AUTH_PASSWORD;
if (authUsername !== undefined && authPassword !== undefined) {
  headers.Authorization = "Basic " + Buffer.from(authUsername + ":" + authPassword).toString("base64");
}
`
    : "";

  return {
    connection: `连接方式：Streamable HTTP\n服务地址：${previewHttpEndpoint(endpoint)}${endpoint.credentialParameters.length || endpoint.basicAuth ? `\n凭据占位符：${credentialPlaceholder}` : ""}${endpoint.basicAuth ? "\n认证方式：Basic Auth（请设置 MCP_AUTH_USERNAME 与 MCP_AUTH_PASSWORD）" : ""}`,
    python: `# 当前连接方式：Streamable HTTP。需要安装 Python MCP SDK（pip install mcp）。
# 如服务器要求 Bearer 认证，请设置 MCP_AUTH_TOKEN 环境变量。
import asyncio
import json
import os
from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client

${pythonEndpointSetup}headers = {}
${pythonBasicAuthSetup}auth_token = os.getenv("MCP_AUTH_TOKEN")
if auth_token and "Authorization" not in headers:
    headers["Authorization"] = f"Bearer {auth_token}"

async def main():
    async with streamablehttp_client(endpoint, headers=headers) as (read_stream, write_stream, _):
        async with ClientSession(read_stream, write_stream) as session:
            await session.initialize()
            ${pythonCall.replace("\n", "\n            ")}
            result = await session.call_tool(name=tool_name, arguments=arguments)
            print(result)

asyncio.run(main())
`,
    typescript: `// 当前连接方式：Streamable HTTP。需要安装 TypeScript MCP SDK（npm install @modelcontextprotocol/sdk）。
// 如服务器要求 Bearer 认证，请设置 MCP_AUTH_TOKEN 环境变量。
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

${typescriptEndpointSetup}const headers: Record<string, string> = process.env.MCP_AUTH_TOKEN
  ? { Authorization: "Bearer " + process.env.MCP_AUTH_TOKEN }
  : {};
${typescriptBasicAuthSetup}const authToken = process.env.MCP_AUTH_TOKEN;
if (authToken && !headers.Authorization) {
  headers.Authorization = "Bearer " + authToken;
}
const client = new Client({ name: "mcp-tool-example", version: "1.0.0" });
const transport = new StreamableHTTPClientTransport(endpoint, {
  requestInit: { headers },
});

await client.connect(transport);
try {
  const toolName = ${JSON.stringify(toolName)};
  const argumentsObject = ${serializedArguments};
  const result = await client.callTool({ name: toolName, arguments: argumentsObject });
  console.dir(result, { depth: null });
} finally {
  await client.close();
  await transport.close();
}
`,
  };
}

function safeHttpEndpoint(value: string): { url: string; credentialParameters: string[]; basicAuth: boolean } {
  const endpoint = new URL(value);
  const basicAuth = Boolean(endpoint.username || endpoint.password);
  const safeParameters: Array<[string, string]> = [];
  const credentialParameters: string[] = [];

  endpoint.searchParams.forEach((parameterValue, name) => {
    if (isCredentialName(name)) {
      credentialParameters.push(name);
    } else {
      safeParameters.push([name, parameterValue]);
    }
  });

  endpoint.username = "";
  endpoint.password = "";
  endpoint.hash = "";
  endpoint.search = "";
  for (const [name, parameterValue] of safeParameters) {
    endpoint.searchParams.append(name, parameterValue);
  }

  return { url: endpoint.toString(), credentialParameters, basicAuth };
}

function previewHttpEndpoint(endpoint: { url: string; credentialParameters: string[]; basicAuth: boolean }): string {
  const parameters = endpoint.credentialParameters.map((name) => `${name}=${credentialPlaceholder}`);
  const suffix = parameters.length
    ? `${endpoint.url.includes("?") ? "&" : "?"}${parameters.join("&")}`
    : "";
  return `${endpoint.url}${suffix}`;
}

function sanitizeStdioArgs(args: string[]): { args: string[]; redacted: boolean } {
  const sanitized: string[] = [];
  let redacted = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    const cleaned = sanitizeArgument(argument);
    if (cleaned.redacted) {
      sanitized.push(cleaned.value);
      redacted = true;
      continue;
    }

    const equalsIndex = argument.indexOf("=");
    const flag = equalsIndex < 0 ? argument : argument.slice(0, equalsIndex);
    if (/^--?/.test(flag) && isCredentialName(flag.replace(/^--?/, ""))) {
      sanitized.push(flag);
      if (equalsIndex >= 0) {
        sanitized[sanitized.length - 1] = `${flag}=${credentialPlaceholder}`;
      } else if (index + 1 < args.length && !args[index + 1]!.startsWith("--")) {
        sanitized.push(credentialPlaceholder);
        index += 1;
      } else {
        sanitized.push(credentialPlaceholder);
      }
      redacted = true;
      continue;
    }

    sanitized.push(cleaned.value);
  }

  return { args: sanitized, redacted };
}

function sanitizeArgument(value: string): { value: string; redacted: boolean } {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed && typeof parsed === "object") {
      const sanitized = sanitizeJsonValue(parsed);
      if (sanitized.redacted) {
        return { value: JSON.stringify(sanitized.value), redacted: true };
      }
    }
  } catch {
    // Ordinary command-line arguments are handled as text below.
  }

  let redacted = false;
  let sanitized = value.replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
    let urlText = match;
    let trailing = "";
    while (/[),.;\]}]$/.test(urlText)) {
      trailing = urlText.slice(-1) + trailing;
      urlText = urlText.slice(0, -1);
    }
    try {
      const endpoint = safeHttpEndpoint(urlText);
      if (urlText !== endpoint.url || endpoint.credentialParameters.length) redacted = true;
      if (endpoint.basicAuth) {
        const parsedEndpoint = new URL(endpoint.url);
        parsedEndpoint.username = credentialPlaceholder;
        parsedEndpoint.password = credentialPlaceholder;
        endpoint.url = parsedEndpoint.toString().replaceAll(encodeURIComponent(credentialPlaceholder), credentialPlaceholder);
        redacted = true;
      }
      for (const name of endpoint.credentialParameters) {
        const encodedName = encodeURIComponent(name);
        endpoint.url += `${endpoint.url.includes("?") ? "&" : "?"}${encodedName}=${encodeURIComponent(credentialPlaceholder)}`;
      }
      return endpoint.url.replaceAll(encodeURIComponent(credentialPlaceholder), credentialPlaceholder) + trailing;
    } catch {
      redacted = true;
      return `<已隐藏的连接 URL>${trailing}`;
    }
  });

  sanitized = sanitized.replace(/(authorization\s*:\s*(?:bearer|basic)\s+)[^\s"'`,;}]+/gi, (_match, prefix: string) => {
    redacted = true;
    return `${prefix}${credentialPlaceholder}`;
  });
  sanitized = sanitized.replace(/(bearer\s+)[^\s"'`,;}]+/gi, (_match, prefix: string) => {
    redacted = true;
    return `${prefix}${credentialPlaceholder}`;
  });
  const assignment = new RegExp(`((?:^|[\\s,{;])(?:--)?${credentialKeySource}[\\w-]*\\s*[=:]\\s*)("[^"]*"|'[^']*'|[^\\s,;}]+)`, "gi");
  sanitized = sanitized.replace(assignment, (_match, prefix: string, original: string) => {
    redacted = true;
    const quote = original.startsWith("'") ? "'" : original.startsWith('"') ? '"' : "";
    return `${prefix}${quote}${credentialPlaceholder}${quote}`;
  });

  return { value: sanitized, redacted };
}

function sanitizeJsonValue(value: unknown): { value: unknown; redacted: boolean } {
  if (typeof value === "string") return sanitizeArgument(value);
  if (Array.isArray(value)) {
    let redacted = false;
    const sanitized = value.map((item) => {
      const result = sanitizeJsonValue(item);
      redacted ||= result.redacted;
      return result.value;
    });
    return { value: sanitized, redacted };
  }
  if (value && typeof value === "object") {
    let redacted = false;
    const sanitized = Object.fromEntries(Object.entries(value).map(([name, item]) => {
      if (isCredentialName(name)) {
        redacted = true;
        return [name, credentialPlaceholder];
      }
      const result = sanitizeJsonValue(item);
      redacted ||= result.redacted;
      return [name, result.value];
    }));
    return { value: sanitized, redacted };
  }
  return { value, redacted: false };
}

function isCredentialName(name: string): boolean {
  const normalized = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2");
  return credentialKeyPattern.test(normalized);
}
