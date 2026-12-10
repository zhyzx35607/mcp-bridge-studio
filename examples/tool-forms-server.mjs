import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const server = new Server(
  { name: "tool-forms-example", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: "echo_schema",
    description: "原样返回表单参数，用于验证复杂输入序列化。",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", title: "文本", description: "填写一段文本。" },
        count: { type: "integer", title: "数量", minimum: 0 },
        enabled: { type: "boolean", title: "启用" },
        mode: { type: "string", title: "模式", enum: ["快速", "完整"] },
        labels: { type: "array", title: "标签", items: { type: "string" } },
        nested: {
          type: "object",
          title: "嵌套选项",
          properties: {
            region: { type: "string", title: "区域" },
            weight: { type: "number", title: "权重" },
          },
          required: ["region", "weight"],
        },
      },
      required: ["text", "count", "enabled", "mode", "labels", "nested"],
    },
  }],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const args = request.params.arguments ?? {};
  if (args.text === "__tool_forms_error__") throw new Error("示例工具已按请求触发调用错误。");
  return {
    content: [{ type: "text", text: "已收到表单参数。" }],
    structuredContent: { received: args },
  };
});

await server.connect(new StdioServerTransport());
