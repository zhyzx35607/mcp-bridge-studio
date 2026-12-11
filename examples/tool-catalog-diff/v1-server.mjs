import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const server = new Server(
  { name: "tool-catalog-diff-demo", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "search_records",
      description: "搜索记录（升级前版本）。",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "搜索关键词。" },
          limit: { type: "integer", description: "最多返回条数。" },
          includeArchived: { type: "boolean", description: "是否包含归档记录。" },
          region: { type: "string", description: "区域代码。" },
          category: { type: "string", description: "分类筛选值。" },
        },
        required: ["query"],
      },
    },
    {
      name: "list_categories",
      description: "列出可用分类。",
      inputSchema: {
        type: "object",
        properties: { prefix: { type: "string", description: "可选的分类前缀。" } },
      },
    },
    {
      name: "legacy_export",
      description: "旧版导出入口。",
      inputSchema: {
        type: "object",
        properties: { format: { type: "string", enum: ["csv", "json"] } },
        required: ["format"],
      },
    },
  ],
}));

await server.connect(new StdioServerTransport());
