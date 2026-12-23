#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { parseServerConfig, type ImportedServerConfig } from "./server_import/importer.js";

const [subcommand, ...args] = process.argv.slice(2);

const commandUsage = "用法：\n  mcp-bridge resources list [--json]\n  mcp-bridge resources read <资源 URI> [--json]\n  mcp-bridge import-openapi <文件或网址> --serve [--port 7331]";
const resourceUsage = "用法：\n  mcp-bridge resource:list [--json]\n  mcp-bridge resource:read <资源 URI> [--output <文件>] [--json]";
const toolCallUsage = "  mcp-bridge tool:call --server <JSON配置路径> [--server-name <服务器名>] --tool <工具名> [--args '<JSON对象>']";

function usage(): never {
  console.error(`${commandUsage}\n${resourceUsage}\n${toolCallUsage}\n\nMCP 客户端 JSON 配置也可在 Studio 网页连接面板导入。`);
  process.exit(2);
}

if (subcommand === "--help" || subcommand === "-h" || subcommand === undefined) {
  console.log(`MCP Bridge 命令行工具\n\n${commandUsage}\n${resourceUsage}\n${toolCallUsage}\n\n资源命令使用 Studio 最近保存的连接配置，文件位于 .tmp/connection-playground-profiles.json。\nresource:read 默认输出服务器返回的原始文本；可用 --output <文件> 保存副本。\ntool:call 使用标准 mcpServers 或 VS Code servers JSON 配置连接 MCP 服务；多服务器配置需指定 --server-name。\nMCP 客户端 JSON 配置也可在 Studio 网页连接面板导入。`);
  process.exit(0);
}

if (subcommand === "resources" || subcommand === "resource:list" || subcommand === "resource:read") {
  const resourceArgs = subcommand === "resource:list"
    ? ["list", ...args]
    : subcommand === "resource:read"
      ? ["read", ...args]
      : args;
  try {
    await runResources(resourceArgs);
  } catch (error) {
    console.error(`资源命令失败：${errorMessage(error)}`);
    process.exitCode = 1;
  }
} else if (subcommand === "import-openapi") {
  await runOpenApi(args);
} else if (subcommand === "tool:call") {
  try {
    await runToolCall(args);
  } catch (error) {
    console.error(`工具调用失败：${errorMessage(error)}`);
    process.exitCode = 1;
  }
} else {
  usage();
}

async function runResources(resourceArgs: string[]): Promise<void> {
  const [action, ...options] = resourceArgs;
  let jsonOutput = false;
  let outputPath: string | undefined;
  const operands: string[] = [];
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index]!;
    if (option === "--json") {
      jsonOutput = true;
    } else if (option === "--output" || option === "-o") {
      if (outputPath !== undefined) usage();
      const nextOption = options[++index];
      if (!nextOption || nextOption.startsWith("-")) usage();
      outputPath = nextOption;
    } else if (option.startsWith("-")) {
      usage();
    } else {
      operands.push(option);
    }
  }
  if (action === "list" && (operands.length !== 0 || outputPath !== undefined)) usage();
  if (action === "read" && operands.length !== 1) usage();
  if (action !== "list" && action !== "read") usage();
  if (action === "read" && jsonOutput && outputPath !== undefined) usage();

  const profilePath = path.resolve(process.cwd(), ".tmp/connection-playground-profiles.json");
  let stored: { profiles?: unknown; lastProfileId?: unknown };
  try {
    stored = JSON.parse(await readFile(profilePath, "utf8")) as typeof stored;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`未找到已保存的工作台连接配置：${profilePath}。请先在工作台连接服务器。`);
    }
    throw error;
  }
  const profiles = Array.isArray(stored.profiles) ? stored.profiles.filter(isRecord) : [];
  const profile = profiles.find((item) => item.id === stored.lastProfileId) ?? profiles[0];
  if (!profile) throw new Error(`未找到已保存的工作台连接配置：${profilePath}。请先在工作台连接服务器。`);

  const transport = createTransport(profile);
  const client = new Client({ name: "mcp-bridge-cli", version: "1.0.0" });
  try {
    await client.connect(transport);
    if (action === "list") {
      if (!client.getServerCapabilities()?.resources) {
        throw new Error("此 MCP 服务器未声明资源支持，无法列出资源。");
      }
      const resources = await collectPages((cursor) => client.listResources(cursor ? { cursor } : {}), "resources")
        .catch((error: unknown) => {
          if (isMethodNotFound(error)) throw new Error("此 MCP 服务器不支持列出资源。", { cause: error });
          throw new Error(`无法列出 MCP 资源：${errorMessage(error)}`, { cause: error });
        });
      const templates = await collectPages((cursor) => client.listResourceTemplates(cursor ? { cursor } : {}), "resourceTemplates")
        .catch((error: unknown) => {
          if (isMethodNotFound(error)) return [];
          throw new Error(`无法列出 MCP 资源模板：${errorMessage(error)}`, { cause: error });
        });
      if (jsonOutput) {
        console.log(JSON.stringify({ resources, resourceTemplates: templates }, null, 2));
      } else {
        if (resources.length === 0 && templates.length === 0) {
          console.log("此 MCP 服务器没有公开资源或资源模板。");
          return;
        }
        if (resources.length > 0) {
          console.log("资源");
          for (const resource of resources) {
            console.log(`  ${resource.name ?? "未命名资源"}  ${resource.uri}  类型：${resource.mimeType ?? "未提供"}`);
            if (resource.description) console.log(`    ${resource.description}`);
          }
        }
        if (templates.length > 0) {
          console.log("资源模板");
          for (const template of templates) {
            console.log(`  ${template.name}  ${template.uriTemplate}${template.mimeType ? `  (${template.mimeType})` : ""}`);
            if (template.description) console.log(`    ${template.description}`);
          }
        }
      }
    } else {
      const uri = operands[0]!;
      if (!client.getServerCapabilities()?.resources) {
        throw new Error("此 MCP 服务器未声明资源支持，无法读取资源。");
      }
      let result;
      try {
        result = await client.readResource({ uri });
      } catch (error) {
        if (isMethodNotFound(error)) throw new Error("此 MCP 服务器不支持读取资源。", { cause: error });
        throw new Error(`读取资源失败：未找到资源「${uri}」，或服务器拒绝了读取请求。${errorMessage(error) ? ` 服务器返回：${errorMessage(error)}` : ""}`, { cause: error });
      }
      if (result.contents.length === 0 || result.contents.some((content) => !("text" in content))) {
        throw new Error(`资源「${uri}」没有返回纯文本内容；此命令仅支持文本资源。`);
      }
      if (jsonOutput) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      const text = result.contents.map((content) => "text" in content ? content.text : "").join("");
      if (outputPath !== undefined) {
        await writeFile(path.resolve(process.cwd(), outputPath), text, "utf8");
      }
      process.stdout.write(text);
      if (outputPath !== undefined) console.error(`已保存资源文本：${outputPath}`);
    }
  } finally {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }
}

function isMethodNotFound(error: unknown): boolean {
  if (isRecord(error) && error.code === -32601) return true;
  return /method not found|method .* not found/i.test(errorMessage(error));
}

async function collectPages<T extends "resources" | "resourceTemplates">(
  list: (cursor?: string) => Promise<Record<T, Array<Record<string, unknown>>> & { nextCursor?: string }>,
  key: T,
): Promise<Array<Record<string, unknown>>> {
  const entries: Array<Record<string, unknown>> = [];
  let cursor: string | undefined;
  do {
    const page = await list(cursor);
    entries.push(...page[key]);
    cursor = page.nextCursor;
  } while (cursor);
  return entries;
}

async function runToolCall(toolCallArgs: string[]): Promise<void> {
  if (toolCallArgs.length === 1 && (toolCallArgs[0] === "--help" || toolCallArgs[0] === "-h")) {
    console.log(`命令行调用 MCP 工具\n\n${toolCallUsage}\n参数必须是 JSON 对象；未指定 --args 时使用空对象。\n多服务器配置需通过 --server-name 指定服务器。`);
    return;
  }

  let serverPath: string | undefined;
  let serverName: string | undefined;
  let toolName: string | undefined;
  let rawArguments: string | undefined;
  for (let index = 0; index < toolCallArgs.length; index += 1) {
    const argument = toolCallArgs[index]!;
    if (argument === "--server") {
      if (serverPath !== undefined) usage();
      serverPath = toolCallArgs[++index] ?? usage();
    } else if (argument === "--server-name") {
      if (serverName !== undefined) usage();
      serverName = toolCallArgs[++index] ?? usage();
    } else if (argument === "--tool") {
      if (toolName !== undefined) usage();
      toolName = toolCallArgs[++index] ?? usage();
    } else if (argument === "--args") {
      if (rawArguments !== undefined) usage();
      rawArguments = toolCallArgs[++index] ?? usage();
    } else {
      console.error(`未知选项或意外参数：${argument}`);
      usage();
    }
  }
  if (!serverPath || !toolName) usage();

  let toolArguments: unknown = {};
  if (rawArguments !== undefined) {
    try {
      toolArguments = JSON.parse(rawArguments) as unknown;
    } catch {
      throw new Error("--args 必须是有效的 JSON 对象。");
    }
  }
  if (!isRecord(toolArguments)) throw new Error("--args 必须是 JSON 对象，不能是数组、null 或基本类型。");

  const resolvedServerPath = path.resolve(process.cwd(), serverPath);
  let configText: string;
  try {
    configText = await readFile(resolvedServerPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`未找到 MCP 服务器配置文件：${resolvedServerPath}`);
    }
    throw error;
  }
  const servers = parseServerConfig(configText);
  const selectedServer = serverName
    ? servers.find((server) => server.name === serverName)
    : servers.length === 1 ? servers[0] : undefined;
  if (!selectedServer) {
    if (serverName) throw new Error(`配置中未找到名为“${serverName}”的 MCP 服务器。`);
    throw new Error(`配置包含 ${servers.length} 个 MCP 服务器，请使用 --server-name 指定一个。`);
  }

  const transport = createImportedTransport(selectedServer);
  const client = new Client({ name: "mcp-bridge-cli", version: "1.0.0" });
  try {
    await client.connect(transport);
    const tools = await listAllDiscoveredTools(client);
    const selectedTool = tools.find((tool) => tool.name === toolName);
    if (!selectedTool) {
      throw new Error(`服务器“${selectedServer.name}”未发现工具“${toolName}”。已发现工具：${tools.map((tool) => tool.name).join("、") || "无"}。`);
    }

    console.log(`服务器：${selectedServer.name}`);
    console.log(`已发现工具：${selectedTool.name}`);
    const response = await client.callTool({ name: selectedTool.name, arguments: toolArguments });
    if (!isRecord(response)) {
      throw new Error("工具调用未返回有效的 MCP 结果。");
    }
    const resultContent = response.content;
    if (!Array.isArray(resultContent)) throw new Error("工具调用未返回有效的 MCP 结果。");
    const result = response;
    console.log("工具返回：");
    const textContents = resultContent.filter((content): content is { type: "text"; text: string } =>
      isRecord(content) && content.type === "text" && typeof content.text === "string");
    if (textContents.length > 0) {
      for (const content of textContents) console.log(content.text);
    } else if (resultContent.length > 0) {
      console.log(JSON.stringify(resultContent, null, 2));
    }
    if (result.structuredContent !== undefined) {
      console.log("结构化结果：");
      console.log(JSON.stringify(result.structuredContent, null, 2));
    }
    if (textContents.length === 0 && resultContent.length === 0 && result.structuredContent === undefined) {
      console.log("服务器未返回内容。");
    }
    if (result.isError === true) throw new Error("服务器报告工具执行失败（isError=true）。");
  } finally {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }
}

async function listAllDiscoveredTools(client: Client): Promise<Array<{ name: string }>> {
  const tools: Array<{ name: string }> = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : {});
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

function createImportedTransport(server: ImportedServerConfig): StdioClientTransport | StreamableHTTPClientTransport {
  if (server.transport === "stdio") {
    return new StdioClientTransport({
      command: server.command,
      args: server.args,
      ...(server.env ? { env: server.env } : {}),
      ...(server.cwd ? { cwd: server.cwd } : {}),
      stderr: "inherit",
    });
  }
  return new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: server.headers ? { headers: server.headers } : undefined,
  });
}

function createTransport(profile: Record<string, unknown>): StdioClientTransport | StreamableHTTPClientTransport {
  if (profile.transport === "stdio") {
    if (typeof profile.command !== "string" || !profile.command) throw new Error("已保存的 stdio 配置缺少启动命令。");
    const args = profile.args === undefined ? [] : profile.args;
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) throw new Error("已保存的 stdio 配置参数无效。");
    return new StdioClientTransport({
      command: profile.command,
      args,
      ...(typeof profile.cwd === "string" ? { cwd: profile.cwd } : {}),
      ...(profile.env === undefined ? {} : { env: stringRecord(profile.env, "stdio 环境变量") }),
      stderr: "inherit",
    });
  }
  if (profile.transport === "http" && typeof profile.url === "string") {
    const headers = profile.headers === undefined ? undefined : stringRecord(profile.headers, "HTTP 请求头");
    return new StreamableHTTPClientTransport(new URL(profile.url), {
      requestInit: headers ? { headers } : undefined,
    });
  }
  throw new Error("已保存的工作台连接配置使用了不支持的传输方式。");
}

function stringRecord(value: unknown, label: string): Record<string, string> {
  if (!isRecord(value) || !Object.values(value).every((entry) => typeof entry === "string")) {
    throw new Error(`已保存的工作台连接配置中的${label}无效。`);
  }
  return value as Record<string, string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function runOpenApi(importArgs: string[]): Promise<void> {
  let source: string | undefined;
  let port = "7331";
  let serve = false;
  for (let index = 0; index < importArgs.length; index += 1) {
    const argument = importArgs[index]!;
    if (argument === "--serve") {
      serve = true;
    } else if (argument === "--port") {
      port = importArgs[++index] ?? usage();
    } else if (argument.startsWith("--")) {
      console.error(`未知选项：${argument}`);
      usage();
    } else if (!source) {
      source = argument;
    } else {
      console.error(`意外参数：${argument}`);
      usage();
    }
  }
  if (!source || !serve || !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) usage();

  const here = path.dirname(fileURLToPath(import.meta.url));
  const sourceMode = import.meta.url.endsWith(".ts");
  const serverPath = path.join(here, sourceMode ? "server.ts" : "server.js");
  const child = spawn(process.execPath, [
    ...(sourceMode ? ["--import", "tsx"] : []),
    serverPath,
    "--openapi",
    source,
    "--port",
    port,
  ], { stdio: "inherit", env: process.env });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => child.kill(signal));
  }
  child.once("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  child.once("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exitCode = code ?? 1;
  });
}
