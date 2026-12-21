#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ToolCallPresetStore } from "./tool_call_presets/store.js";

const [subcommand, ...args] = process.argv.slice(2);

const commandUsage = "用法：\n  mcp-bridge resources list [--json]\n  mcp-bridge resources read <资源 URI> [--json]\n  mcp-bridge tool-calls save <名称> --tool <工具名> --args '<JSON对象>' [--connection <连接ID>]\n  mcp-bridge tool-calls list [--connection <连接ID>] [--tool <工具名>]\n  mcp-bridge tool-calls run <名称> [--connection <连接ID>] [--tool <工具名>] [--args '<JSON对象>']\n  mcp-bridge tool-calls delete <名称> [--connection <连接ID>] [--tool <工具名>]\n  mcp-bridge import-openapi <文件或网址> --serve [--port 7331]";

function usage(): never {
  console.error(`${commandUsage}\n\nMCP 客户端 JSON 配置请在 Studio 网页连接面板导入；CLI 不提供此导入命令。`);
  process.exit(2);
}

if (subcommand === "--help" || subcommand === "-h" || subcommand === undefined) {
  console.log(`MCP Bridge 命令行工具\n\n${commandUsage}\n\n资源命令使用 Studio 最近保存的连接配置，文件位于 .tmp/connection-playground-profiles.json。\n保存调用只保存工具名、参数和连接 ID，不会调用工具或复制连接密钥；运行命令才会实际调用工具。\nMCP 客户端 JSON 配置请在 Studio 网页连接面板导入；CLI 不提供此导入命令。`);
  process.exit(0);
}

try {
  if (subcommand === "resources") {
    await runResources(args);
  } else if (subcommand === "tool-calls") {
    await runToolCalls(args);
  } else if (subcommand === "import-openapi") {
    await runOpenApi(args);
  } else {
    usage();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

async function runResources(resourceArgs: string[]): Promise<void> {
  const [action, ...options] = resourceArgs;
  const jsonOutput = options.includes("--json");
  const operands = options.filter((option) => option !== "--json");
  if (options.some((option) => option.startsWith("--") && option !== "--json")) usage();
  if (action === "list" && operands.length !== 0) usage();
  if (action === "read" && operands.length !== 1) usage();
  if (action !== "list" && action !== "read") usage();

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
      const [resources, templates] = await Promise.all([
        collectPages((cursor) => client.listResources(cursor ? { cursor } : {}), "resources").catch(() => []),
        collectPages((cursor) => client.listResourceTemplates(cursor ? { cursor } : {}), "resourceTemplates").catch(() => []),
      ]);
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
            console.log(`  ${resource.name}  ${resource.uri}${resource.mimeType ? `  (${resource.mimeType})` : ""}`);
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
      const result = await client.readResource({ uri: operands[0]! });
      if (jsonOutput) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      for (const content of result.contents) {
        if ("text" in content) {
          if (content.mimeType?.includes("json")) {
            try {
              console.log(JSON.stringify(JSON.parse(content.text), null, 2));
            } catch {
              console.log(content.text);
            }
          } else {
            console.log(content.text);
          }
        } else {
          console.log(`[${content.mimeType ?? "application/octet-stream"}] base64: ${content.blob}`);
        }
      }
    }
  } finally {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }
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

function createTransport(profile: Record<string, unknown>): StdioClientTransport | StreamableHTTPClientTransport {
  if (profile.transport === "stdio") {
    if (typeof profile.command !== "string" || !profile.command) throw new Error("已保存的 stdio 配置缺少启动命令。");
    const args = profile.args === undefined ? [] : profile.args;
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) throw new Error("已保存的 stdio 配置参数无效。");
    if (profile.env !== undefined && !isStringRecord(profile.env)) throw new Error("已保存的 stdio 配置环境变量无效。");
    return new StdioClientTransport({
      command: profile.command,
      args,
      ...(isStringRecord(profile.env) ? { env: profile.env } : {}),
      ...(typeof profile.cwd === "string" ? { cwd: profile.cwd } : {}),
      stderr: "inherit",
    });
  }
  if (profile.transport === "http" && typeof profile.url === "string") {
    if (profile.headers !== undefined && !isStringRecord(profile.headers)) throw new Error("已保存的 HTTP 配置请求头无效。");
    return new StreamableHTTPClientTransport(new URL(profile.url), {
      ...(isStringRecord(profile.headers) ? { requestInit: { headers: profile.headers } } : {}),
    });
  }
  throw new Error("已保存的工作台连接配置使用了不支持的传输方式。");
}

type ParsedToolCallOptions = { positionals: string[]; values: Record<string, string> };

async function runToolCalls(commandArgs: string[]): Promise<void> {
  const [action, ...remaining] = commandArgs;
  const parsed = parseToolCallOptions(remaining);
  const [name, ...extraPositionals] = parsed.positionals;
  const connectionId = parsed.values.connection;
  const toolName = parsed.values.tool;
  const store = new ToolCallPresetStore(path.resolve(process.cwd(), ".tmp"));

  if (action === "list") {
    if (name || extraPositionals.length) usage();
    const presets = await store.list(connectionId, toolName);
    if (presets.length === 0) {
      console.log("没有找到匹配的已保存工具调用。");
      return;
    }
    for (const preset of presets) {
      console.log(`${preset.name}  工具：${preset.toolName}  连接：${preset.serverId}`);
    }
    return;
  }

  if (action === "save") {
    if (!name || extraPositionals.length || !toolName || !parsed.values.args) usage();
    const argumentsObject = parseArgumentsJson(parsed.values.args);
    const profile = await selectProfile(connectionId);
    console.error("提示：调用参数可能包含敏感内容；保存前请检查参数。连接密钥不会复制到调用预设中。");
    const sameName = (await store.list(profile.id)).filter((preset) => preset.name === name);
    const existing = sameName.find((preset) => preset.toolName === toolName);
    const preset = existing
      ? await store.update(existing.id, { toolName, arguments: argumentsObject })
      : await store.create({ serverId: profile.id, toolName, name, arguments: argumentsObject });
    if (!preset) throw new Error(`保存「${name}」失败，请重试。`);
    console.log(`已保存「${preset.name}」（工具：${preset.toolName}，连接：${profile.name}）。保存操作未调用 MCP 工具。`);
    return;
  }

  if (action === "run") {
    if (!name || extraPositionals.length) usage();
    const candidates = (await store.list(connectionId, toolName)).filter((preset) => preset.name === name);
    const preset = selectPreset(candidates, name);
    const profile = await findProfile(preset.serverId);
    const argumentsObject = parsed.values.args === undefined ? preset.arguments : parseArgumentsJson(parsed.values.args);
    const transport = createTransport(profile);
    const client = new Client({ name: "mcp-bridge-cli", version: "1.0.0" });
    try {
      try {
        await client.connect(transport);
      } catch (error) {
        throw new Error(`无法连接到「${profile.name}」。请检查连接配置、服务启动命令或服务地址后重试。${formatError(error)}`);
      }
      const tools = await listAllTools(client);
      if (!tools.some((tool) => tool.name === preset.toolName)) {
        throw new Error(`连接「${profile.name}」当前没有工具「${preset.toolName}」。请检查工具名，并确认 MCP 服务已启动且公开该工具。`);
      }
      const result = await client.callTool({ name: preset.toolName, arguments: argumentsObject });
      console.log(JSON.stringify(result, null, 2));
      if (result.isError) process.exitCode = 1;
    } finally {
      await client.close().catch(() => undefined);
      await transport.close().catch(() => undefined);
    }
    return;
  }

  if (action === "delete") {
    if (!name || extraPositionals.length) usage();
    const candidates = (await store.list(connectionId, toolName)).filter((preset) => preset.name === name);
    const preset = selectPreset(candidates, name);
    await store.remove(preset.id);
    console.log(`已删除「${preset.name}」（工具：${preset.toolName}）。`);
    return;
  }

  usage();
}

function parseToolCallOptions(args: string[]): ParsedToolCallOptions {
  const positionals: string[] = [];
  const values: Record<string, string> = {};
  const flags: Record<string, string> = {
    "--connection": "connection",
    "--tool": "tool",
    "--args": "args",
  };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    const key = flags[argument];
    if (key) {
      const value = args[++index];
      if (!value || value.startsWith("--")) throw new Error(`${argument} 后必须提供值。`);
      if (values[key] !== undefined) throw new Error(`${argument} 不能重复指定。`);
      values[key] = value;
    } else if (argument.startsWith("--")) {
      throw new Error(`未知选项：${argument}\n\n${commandUsage}`);
    } else {
      positionals.push(argument);
    }
  }
  return { positionals, values };
}

function parseArgumentsJson(raw: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("参数必须是有效的 JSON 对象，例如：'{\"query\":\"中文关键词\"}'。");
  }
  if (!isRecord(parsed)) throw new Error("参数必须是 JSON 对象，不能是数组、字符串或 null。");
  return parsed;
}

function selectPreset(candidates: Awaited<ReturnType<ToolCallPresetStore["list"]>>, name: string) {
  if (candidates.length === 0) throw new Error(`没有找到名为「${name}」的已保存工具调用。请先使用 tool-calls save 保存。`);
  if (candidates.length > 1) {
    throw new Error(`找到多个名为「${name}」的工具调用。请使用 --connection 和/或 --tool 指定目标。`);
  }
  return candidates[0]!;
}

async function selectProfile(id?: string): Promise<Record<string, unknown> & { id: string; name: string }> {
  const stored = await readStoredProfiles();
  const profiles = stored.profiles.filter(isRecord);
  const profile = id
    ? profiles.find((item) => item.id === id)
    : profiles.find((item) => item.id === stored.lastProfileId) ?? profiles[0];
  if (!profile || typeof profile.id !== "string") {
    throw new Error(id
      ? `未找到连接「${id}」。请先在 Studio 中保存连接配置，或检查 --connection 的连接 ID。`
      : "未找到已保存的工作台连接配置。请先在 Studio 连接 MCP 服务后重试。\n配置文件：.tmp/connection-playground-profiles.json");
  }
  return { ...profile, id: profile.id, name: typeof profile.name === "string" ? profile.name : profile.id };
}

async function findProfile(id: string): Promise<Record<string, unknown> & { id: string; name: string }> {
  return selectProfile(id);
}

async function readStoredProfiles(): Promise<{ profiles: unknown[]; lastProfileId?: unknown }> {
  const profilePath = path.resolve(process.cwd(), ".tmp/connection-playground-profiles.json");
  let stored: { profiles?: unknown; lastProfileId?: unknown };
  try {
    stored = JSON.parse(await readFile(profilePath, "utf8")) as typeof stored;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`未找到已保存的工作台连接配置。请先在 Studio 连接 MCP 服务后重试。\n配置文件：${profilePath}`);
    }
    throw error;
  }
  return { profiles: Array.isArray(stored.profiles) ? stored.profiles : [], lastProfileId: stored.lastProfileId };
}

async function listAllTools(client: Client): Promise<Array<{ name: string }>> {
  const tools: Array<{ name: string }> = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : {});
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

function formatError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message ? ` 原始错误：${message}` : "";
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
