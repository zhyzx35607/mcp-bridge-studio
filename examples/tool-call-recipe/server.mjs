import { appendFile, mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const toolName = "read_sample_text_file";
const maximumFileSize = 256 * 1024;
const sampleContent = new Map([
  ["welcome.txt", "欢迎使用 MCP 可复用工具调用模板示例。\n这个工具只读取启动时创建的临时样例目录中的文本文件。\n"],
  ["notes/recipe.md", "# 可复用调用记录\n\n将相对路径保存为模板参数，之后可以用同一工具再次读取。\n"],
]);
const sampleRoot = await mkdtemp(path.join(os.tmpdir(), "mcp-tool-call-recipe-"));
const sampleRootRealPath = await realpath(sampleRoot);
const allowedPaths = new Set(sampleContent.keys());
const logPath = path.join(process.cwd(), "tool-call-recipe-executions.jsonl");
let pendingLogWrite = Promise.resolve();
let sampleRootCleanup;
let shutdown;

function cleanupSampleRoot() {
  sampleRootCleanup ??= rm(sampleRoot, { recursive: true, force: true });
  return sampleRootCleanup;
}

process.once("exit", () => {
  rmSync(sampleRoot, { recursive: true, force: true });
});

for (const [relativePath, content] of sampleContent) {
  const samplePath = path.join(sampleRoot, ...relativePath.split("/"));
  await mkdir(path.dirname(samplePath), { recursive: true });
  await writeFile(samplePath, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
}

const server = new Server(
  { name: "tool-call-recipe-example", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: toolName,
    description: "只读取启动时创建的临时样例目录中的 UTF-8 文本文件。path 必须是列出的相对路径。",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "样例目录中的相对文件路径，例如 welcome.txt 或 notes/recipe.md。",
          enum: [...allowedPaths],
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        text: { type: "string" },
      },
      required: ["path", "text"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const requestedTool = request.params.name === toolName ? toolName : "unknown";
  let relativePath;
  try {
    if (request.params.name !== toolName) throw new ToolError("unknown_tool", "未知工具。");
    relativePath = normalizeRelativePath(request.params.arguments?.path);
    const samplePath = path.resolve(sampleRootRealPath, ...relativePath.split("/"));
    const resolvedPath = await realpath(samplePath).catch(() => {
      throw new ToolError("not_found", "样例文件不存在。");
    });
    if (resolvedPath !== sampleRootRealPath && !resolvedPath.startsWith(`${sampleRootRealPath}${path.sep}`)) {
      throw new ToolError("outside_sample_directory", "不允许读取样例目录之外的文件。");
    }

    const fileInfo = await stat(resolvedPath);
    if (!fileInfo.isFile()) throw new ToolError("not_a_file", "目标不是普通文件。");
    if (fileInfo.size > maximumFileSize) throw new ToolError("file_too_large", "样例文件超过大小限制。");

    const fileBuffer = await readFile(resolvedPath);
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(fileBuffer);
    } catch {
      throw new ToolError("invalid_text", "文件不是有效的 UTF-8 文本。");
    }

    await writeExecutionRecord({
      timestamp: new Date().toISOString(),
      tool: toolName,
      path: relativePath,
      outcome: "success",
      bytesRead: fileBuffer.byteLength,
    });
    const result = { path: relativePath, text };
    return {
      content: [{ type: "text", text }],
      structuredContent: result,
    };
  } catch (error) {
    const toolError = error instanceof ToolError ? error : new ToolError("read_failed", "读取样例文件失败。");
    try {
      await writeExecutionRecord({
        timestamp: new Date().toISOString(),
        tool: requestedTool,
        ...(relativePath ? { path: relativePath } : {}),
        outcome: "error",
        errorCode: toolError.code,
      });
    } catch {
      return { content: [{ type: "text", text: "执行记录写入失败。" }], isError: true };
    }
    return { content: [{ type: "text", text: toolError.message }], isError: true };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);

function handleShutdown(signal) {
  process.exitCode ??= signal === "SIGINT" ? 130 : 143;
  shutdown ??= (async () => {
    try {
      await transport.close();
    } catch {}
    try {
      await cleanupSampleRoot();
    } catch {}
  })();
}

process.on("SIGINT", () => handleShutdown("SIGINT"));
process.on("SIGTERM", () => handleShutdown("SIGTERM"));

function normalizeRelativePath(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new ToolError("invalid_path", "path 必须是非空相对路径。");
  }
  const requestedPath = value.trim();
  if (requestedPath.includes("\\") || path.posix.isAbsolute(requestedPath) || path.win32.isAbsolute(requestedPath)) {
    throw new ToolError("invalid_path", "path 必须是样例目录中的相对路径。");
  }
  if (requestedPath.split("/").includes("..")) {
    throw new ToolError("invalid_path", "path 必须位于样例目录内。");
  }
  const normalizedPath = path.posix.normalize(requestedPath);
  if (normalizedPath === "." || normalizedPath === ".." || normalizedPath.startsWith("../")) {
    throw new ToolError("invalid_path", "path 必须位于样例目录内。");
  }
  if (!allowedPaths.has(normalizedPath)) throw new ToolError("not_found", "样例文件不存在。");
  return normalizedPath;
}

function writeExecutionRecord(record) {
  const line = `${JSON.stringify(record)}\n`;
  const write = pendingLogWrite.then(() => appendFile(logPath, line, { encoding: "utf8", mode: 0o600 }));
  pendingLogWrite = write.catch(() => {});
  return write;
}

class ToolError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
