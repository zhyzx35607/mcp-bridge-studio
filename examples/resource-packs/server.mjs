import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListResourcesRequestSchema, ReadResourceRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const library = path.join(path.dirname(fileURLToPath(import.meta.url)), "library");
const notes = [
  { uri: "notes://library/01-start-here.md", file: "01-start-here.md", name: "Start here", description: "An introduction to the offline notes library.", mimeType: "text/markdown" },
  { uri: "notes://library/02-field-notes.txt", file: "02-field-notes.txt", name: "Field notes", description: "Plain text notes with a small code sample.", mimeType: "text/plain" },
  { uri: "notes://library/03-reading-offline.md", file: "03-reading-offline.md", name: "Reading offline", description: "How to keep a small reference pack useful without a network.", mimeType: "text/markdown" },
];

const server = new Server(
  { name: "local-notes-library", version: "1.0.0" },
  { capabilities: { resources: {} } },
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: notes.map(({ file: _file, ...resource }) => resource),
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const note = notes.find((candidate) => candidate.uri === request.params.uri);
  if (!note) throw new Error(`Unknown notes resource: ${request.params.uri}`);
  return {
    contents: [{
      uri: note.uri,
      mimeType: note.mimeType,
      text: await readFile(path.join(library, note.file), "utf8"),
    }],
  };
});

await server.connect(new StdioServerTransport());
