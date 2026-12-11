import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const orders = [
  { "订单编号": "订单-003", "客户": "王芳", "金额": 256.75, "状态": "待处理", "详情": { "城市": "杭州", "备注": "礼品包装" } },
  { "订单编号": "订单-002", "客户": "李雷", "金额": 85, "状态": "已完成", "详情": { "城市": "上海", "备注": "普通配送" } },
  { "订单编号": "订单-001", "客户": "张三", "金额": 128.5, "状态": "待处理", "详情": { "城市": "杭州", "备注": "优先发货" } },
];

const server = new Server(
  { name: "结果表格示例服务器", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "list_orders",
      description: "返回订单列表，包含中文、数值和嵌套详情。",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      outputSchema: {
        type: "object",
        properties: {
          orders: {
            type: "array",
            items: {
              type: "object",
              properties: {
                "订单编号": { type: "string" },
                "客户": { type: "string" },
                "金额": { type: "number" },
                "状态": { type: "string" },
                "详情": { type: "object" },
              },
            },
          },
        },
        required: ["orders"],
      },
    },
    {
      name: "get_status",
      description: "返回一条普通文本状态，不包含表格数据。",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  if (params.name === "list_orders") {
    return {
      content: [{ type: "text", text: `已找到 ${orders.length} 条订单记录。` }],
      structuredContent: { orders },
    };
  }
  if (params.name === "get_status") {
    return { content: [{ type: "text", text: "服务运行正常，当前没有可转换成表格的列表。" }] };
  }
  throw new Error(`未知工具：${params.name}`);
});

await server.connect(new StdioServerTransport());
