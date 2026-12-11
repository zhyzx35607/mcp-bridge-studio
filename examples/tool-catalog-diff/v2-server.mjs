import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const server = new Server(
  { name: "tool-catalog-diff-demo", version: "2.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "search_records",
      description: "搜索记录（升级后版本）。",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "搜索关键词。" },
          limit: { type: "number", description: "最多返回条数（现为必填）。" },
          includeArchived: { type: "boolean", description: "是否包含归档记录（现为必填）。" },
          region: { type: "array", items: { type: "string" }, description: "区域代码列表（类型已变化）。" },
          categoryId: { type: "string", description: "分类标识（参数已改名）。" },
          workspace: { type: "string", description: "工作区标识（新增必填参数）。" },
        },
        required: ["query", "limit", "includeArchived", "workspace"],
      },
    },
    {
      name: "get_record",
      description: "按编号读取单条记录（新增工具）。",
      inputSchema: {
        type: "object",
        properties: { recordId: { type: "string", description: "记录编号。" } },
        required: ["recordId"],
      },
    },
    {
      name: "export_records",
      description: "新版记录导出工具。",
      inputSchema: {
        type: "object",
        properties: {
          format: { type: "string", enum: ["csv", "json", "ndjson"] },
          destination: { type: "string", description: "导出目标。" },
        },
        required: ["format", "destination"],
      },
    },
  ],
}));

await server.connect(new StdioServerTransport());
