import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const server = new Server(
  { name: "tool-recipes-greeting-fixture", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: "compose_greeting",
    description: "Create a greeting for a named person.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Person to greet", examples: ["Mira"] },
        style: { type: "string", description: "Greeting style", enum: ["warm", "formal"], default: "warm" },
      },
      required: ["name", "style"],
    },
  }],
}));

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  if (params.name !== "compose_greeting") {
    return { content: [{ type: "text", text: `Unknown tool: ${params.name}` }], isError: true };
  }
  const { name, style } = params.arguments ?? {};
  const greeting = style === "formal" ? `Good day, ${name}.` : `Hello, ${name}!`;
  return {
    content: [{ type: "text", text: greeting }],
    structuredContent: { greeting, name, style },
  };
});

await server.connect(new StdioServerTransport());
