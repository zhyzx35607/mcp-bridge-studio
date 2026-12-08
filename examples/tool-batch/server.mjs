import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const root = await realpath(path.resolve(process.argv[2] ?? "examples/tool-batch/library"));
const server = new Server(
  { name: "本地文件检索示例", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: "read_file",
    description: "读取示例目录中的一个 UTF-8 文本文件。路径相对于示例目录。",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "相对路径，例如 01-start-here.md", examples: ["01-start-here.md"] },
      },
      required: ["path"],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name !== "read_file") throw new Error(`未知工具：${request.params.name}`);
  const relativePath = request.params.arguments?.path;
  if (typeof relativePath !== "string" || !relativePath.trim()) throw new Error("path 必须是非空相对路径");

  const filePath = await realpath(path.resolve(root, relativePath));
  if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`)) throw new Error("文件路径超出示例目录");
  const text = await readFile(filePath, "utf8");
  return { content: [{ type: "text", text }], structuredContent: { path: path.relative(root, filePath), text } };
});

await server.connect(new StdioServerTransport());
