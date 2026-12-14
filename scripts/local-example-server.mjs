import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const server = new Server(
  { name: "local-example-server", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: "greet",
    description: "Return a greeting for the supplied name.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Person to greet." },
      },
      required: ["name"],
    },
  }],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name !== "greet") {
    return {
      content: [{ type: "text", text: `Unknown tool: ${request.params.name}` }],
      isError: true,
    };
  }

  const name = request.params.arguments?.name;
  if (typeof name !== "string" || !name.trim()) {
    return {
      content: [{ type: "text", text: "The name argument is required." }],
      isError: true,
    };
  }

  const greeting = `Hello, ${name.trim()}!`;
  return {
    content: [{ type: "text", text: greeting }],
    structuredContent: { greeting },
  };
});

await server.connect(new StdioServerTransport());
