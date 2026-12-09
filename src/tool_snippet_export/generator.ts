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

const secretNames = ["token", "secret", "password", "passwd", "apikey", "authorization", "bearer", "credential", "cookie", "privatekey"];
const secretPlaceholder = "<填写连接凭据>";
const optionPattern = /^--?[a-z][a-z0-9-]*(?:=.*)?$/i;
const headerPattern = /^(\s*([a-z][a-z0-9-]*)(\s*:\s*))/i;

function isSecretName(value: string): boolean {
  const normalized = value.replace(/^-+/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return secretNames.some((name) => normalized.includes(name));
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
    const command = JSON.stringify(profile.command);
    const pythonArgs = JSON.stringify(args);
    const tsArgs = JSON.stringify(args, null, 2);
    const cwdPython = profile.cwd ? `, cwd=${JSON.stringify(profile.cwd)}` : "";
    const cwdTs = profile.cwd ? `, cwd: ${JSON.stringify(profile.cwd)}` : "";
    return {
      description: "当前连接：stdio；启动命令已沿用，凭据参数已替换为填写占位符。",
      python: `server = StdioServerParameters(command=${command}, args=${pythonArgs}${cwdPython})`,
      typescript: `const transport = new StdioClientTransport({\n  command: ${command},\n  args: ${tsArgs}${cwdTs}\n});`,
    };
  }
  const url = "MCP_SERVER_URL";
  return {
    description: "当前连接：Streamable HTTP；请通过 MCP_SERVER_URL 填写端点地址及所需凭据，示例不会导出连接 URL。",
    python: `url = os.environ[${JSON.stringify(url)}]`,
    typescript: `const url = process.env.${url};\nif (!url) throw new Error("请先设置 ${url}");\nconst transport = new StreamableHTTPClientTransport(new URL(url));`,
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
    : "import os\nfrom mcp.client.streamable_http import streamablehttp_client\nfrom mcp import ClientSession";
  const pythonConnect = input.profile.transport === "stdio"
    ? `async with stdio_client(server) as (read_stream, write_stream):`
    : `async with streamablehttp_client(url) as (read_stream, write_stream, _):`;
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
        async with ClientSession(read_stream, write_stream) as session:
            await session.initialize()
            # 修改这里的参数后即可复用本次调用。
            result = await session.call_tool(${name}, arguments=${pythonArgs})
            print(result)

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
