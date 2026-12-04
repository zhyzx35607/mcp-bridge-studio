import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const guide = `# Resource Reader Example

This document comes from a connected MCP server. Use **find in document** to search this text, copy it, or download the original Markdown.

The server also exposes a parameterized JSON resource at \`example://resource-reader/people/{name}\`. Replace \`{name}\` with a person's name to read a personalized profile.
`;
const emptyMode = process.argv.includes("--empty");
const binaryUri = "example://resource-reader/archive.bin";

const server = new Server(
  { name: "resource-reader-example", version: "1.0.0" },
  { capabilities: { resources: {} } },
);

server.setRequestHandler(ListResourcesRequestSchema, async (request) => {
  if (emptyMode || request.params?.cursor !== "binary-page") {
    return {
      resources: emptyMode ? [] : [
        {
          uri: "example://resource-reader/guide",
          name: "Resource Reader guide",
          description: "A Markdown guide for trying the resource reader.",
          mimeType: "text/markdown",
        },
        {
          uri: "example://resource-reader/pixel.gif",
          name: "Tiny GIF",
          description: "A one-pixel image for checking inline image rendering.",
          mimeType: "image/gif",
        },
      ],
      ...(!emptyMode ? { nextCursor: "binary-page" } : {}),
    };
  }
  return {
    resources: [{
      uri: binaryUri,
      name: "Binary archive",
      description: "A small binary file for checking explicit downloads.",
      mimeType: "application/octet-stream",
    }],
  };
});

server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
  resourceTemplates: emptyMode ? [] : [
    {
      uriTemplate: "example://resource-reader/people/{name}",
      name: "Person profile",
      description: "A JSON profile generated for the supplied name.",
      mimeType: "application/json",
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const uri = request.params.uri;
  if (uri === "example://resource-reader/guide") {
    return { contents: [{ uri, mimeType: "text/markdown", text: guide }] };
  }
  if (uri === "example://resource-reader/pixel.gif") {
    return { contents: [{ uri, mimeType: "image/gif", blob: "R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" }] };
  }
  if (uri === binaryUri && !emptyMode) {
    return { contents: [{ uri, mimeType: "application/octet-stream", blob: "AAECA/8=" }] };
  }

  const personMatch = /^example:\/\/resource-reader\/people\/([^/]+)$/.exec(uri);
  if (personMatch) {
    const name = decodeURIComponent(personMatch[1]);
    return {
      contents: [{
        uri,
        mimeType: "application/json",
        text: `${JSON.stringify({ name, message: `Hello, ${name}.`, source: "resource-reader-example" }, null, 2)}\n`,
      }],
    };
  }

  throw new Error(`Unknown resource: ${uri}`);
});

await server.connect(new StdioServerTransport());
