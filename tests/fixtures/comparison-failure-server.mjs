import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const server = new Server(
  { name: "comparison-failure-fixture", version: "1.0.0" },
  { capabilities: { tools: {}, resources: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: "greet",
    description: "Fixture tool that fails for comparison smoke coverage.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  }],
}));

server.setRequestHandler(CallToolRequestSchema, async () => {
  throw new Error("Comparison fixture rejected this call.");
});

server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [] }));
server.setRequestHandler(ReadResourceRequestSchema, async () => ({ contents: [] }));

await server.connect(new StdioServerTransport());
