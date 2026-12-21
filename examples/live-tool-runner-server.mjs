import { createServer } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 7333);

const httpServer = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://${host}`);
  if (url.pathname !== "/mcp") {
    response.writeHead(404, { "content-type": "application/json; charset=utf-8" });
    response.end(JSON.stringify({ error: "Not found" }));
    return;
  }

  const mcpServer = new Server(
    { name: "live-tool-runner-example", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  mcpServer.setRequestHandler(ListToolsRequestSchema, async (incoming) => {
    const tools = [
      {
        name: "echo",
        description: "原样返回输入文本，作为成功的工具调用结果。",
        inputSchema: {
          type: "object",
          properties: { text: { type: "string", description: "要原样返回的文本。" } },
          required: ["text"],
          additionalProperties: false,
        },
        outputSchema: {
          type: "object",
          properties: { echoed: { type: "string" } },
          required: ["echoed"],
          additionalProperties: false,
        },
      },
      {
        name: "intentional_error",
        description: "返回 MCP 工具错误，用于演示工作台中的错误结果展示。",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
      },
    ];
    if (incoming.params?.cursor === "intentional-error-page") return { tools: [tools[1]] };
    return { tools: [tools[0]], nextCursor: "intentional-error-page" };
  });

  mcpServer.setRequestHandler(CallToolRequestSchema, async (incoming) => {
    const arguments_ = incoming.params.arguments ?? {};
    if (incoming.params.name === "echo") {
      console.log(JSON.stringify({
        event: "mcp_tool_call_received",
        name: incoming.params.name,
        arguments: arguments_,
      }));
      if (typeof arguments_.text !== "string") {
        return { content: [{ type: "text", text: "text 参数必须是字符串。" }], isError: true };
      }
      return {
        content: [{ type: "text", text: arguments_.text }],
        structuredContent: { echoed: arguments_.text },
      };
    }

    if (incoming.params.name === "intentional_error") {
      return {
        content: [{ type: "text", text: "这是示例服务器有意返回的工具错误。" }],
        isError: true,
      };
    }

    return {
      content: [{ type: "text", text: `未知工具：${incoming.params.name}` }],
      isError: true,
    };
  });

  const cleanup = () => {
    void transport.close();
    void mcpServer.close();
  };
  response.once("close", cleanup);

  try {
    await mcpServer.connect(transport);
    await transport.handleRequest(request, response);
  } catch (error) {
    cleanup();
    if (!response.headersSent) {
      response.writeHead(500, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
  }
});

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error("PORT must be an integer between 0 and 65535.");
}

httpServer.listen(port, host, () => {
  const address = httpServer.address();
  if (address && typeof address !== "string") {
    console.log(`Live tool runner MCP example: http://${host}:${address.port}/mcp (Streamable HTTP)`);
  }
});
