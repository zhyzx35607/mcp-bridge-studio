import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const server = new Server(
  { name: "connection-playground-example", version: "1.0.0" },
  { capabilities: { tools: {}, resources: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "greet",
      description: "Create a short greeting for a person.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Person to greet", examples: ["Ada"] },
          tone: {
            type: "string",
            description: "Choose the voice for the greeting.",
            enum: ["friendly", "professional"],
            default: "friendly",
          },
          excited: { type: "boolean", description: "Add an exclamation mark", default: false },
        },
        required: ["name"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name !== "greet") {
    return { content: [{ type: "text", text: `Unknown tool: ${request.params.name}` }], isError: true };
  }

  const args = request.params.arguments ?? {};
  const name = typeof args.name === "string" ? args.name.trim() : "";
  if (!name) {
    return { content: [{ type: "text", text: "The name argument is required." }], isError: true };
  }

  const tone = args.tone === "professional" ? "Good day" : "Hello";
  const punctuation = args.excited === true ? "!" : ".";
  const greeting = `${tone}, ${name}${punctuation}`;
  return {
    content: [{ type: "text", text: greeting }],
    structuredContent: { greeting, recipient: name, tone: args.tone === "professional" ? "professional" : "friendly" },
  };
});

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: "example://playground/welcome",
      name: "Welcome note",
      description: "A small static resource exposed by the example server.",
      mimeType: "text/plain",
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== "example://playground/welcome") {
    throw new Error(`Unknown resource: ${request.params.uri}`);
  }
  return {
    contents: [{
      uri: request.params.uri,
      mimeType: "text/plain",
      text: "Welcome to the MCP connection playground. Inspect a schema, try a tool, and keep the request you sent.",
    }],
  };
});

await server.connect(new StdioServerTransport());
