import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const server = new Server(
  { name: "mcp-bridge-tool-call-example", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "add",
      description: "将两个数字相加，并返回文本和结构化结果。",
      inputSchema: {
        type: "object",
        properties: {
          a: { type: "number", description: "第一个加数。" },
          b: { type: "number", description: "第二个加数。" },
        },
        required: ["a", "b"],
        additionalProperties: false,
      },
      outputSchema: {
        type: "object",
        properties: { result: { type: "number" } },
        required: ["result"],
        additionalProperties: false,
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name !== "add") {
    return { content: [{ type: "text", text: `未知工具：${request.params.name}` }], isError: true };
  }

  const arguments_ = request.params.arguments ?? {};
  if (typeof arguments_.a !== "number" || typeof arguments_.b !== "number") {
    return { content: [{ type: "text", text: "参数 a 和 b 必须是数字。" }], isError: true };
  }

  const result = arguments_.a + arguments_.b;
  return {
    content: [{ type: "text", text: String(result) }],
    structuredContent: { result },
  };
});

await server.connect(new StdioServerTransport());
