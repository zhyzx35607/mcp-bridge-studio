import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const profiles = {
  alpha: { serverName: "connection-profile-alpha", toolName: "identify_alpha", marker: "alpha" },
  beta: { serverName: "connection-profile-beta", toolName: "identify_beta", marker: "beta" },
};
const profile = profiles[process.argv[2]];

if (!profile) {
  throw new Error("Pass either 'alpha' or 'beta' as the server profile.");
}

const server = new Server(
  { name: profile.serverName, version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: profile.toolName,
    description: `Identify the ${profile.marker} connection profile.`,
    inputSchema: {
      type: "object",
      properties: { message: { type: "string" } },
      required: ["message"],
    },
  }],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name !== profile.toolName) {
    return { content: [{ type: "text", text: `Unknown tool: ${request.params.name}` }], isError: true };
  }

  const message = request.params.arguments?.message;
  if (typeof message !== "string" || !message.trim()) {
    return { content: [{ type: "text", text: "The message argument is required." }], isError: true };
  }

  return {
    content: [{ type: "text", text: `${profile.marker}: ${message}` }],
    structuredContent: { profile: profile.marker, message },
  };
});

await server.connect(new StdioServerTransport());
