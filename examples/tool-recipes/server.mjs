import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const server = new Server(
  { name: "tool-recipes-example", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "read_text_file",
      description: "Read a UTF-8 text file for a recipe.",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string", description: "Path to the source text file." } },
        required: ["path"],
      },
      outputSchema: {
        type: "object",
        properties: {
          sourcePath: { type: "string", description: "Resolved source file path." },
          text: { type: "string", description: "UTF-8 file contents." },
        },
        required: ["sourcePath", "text"],
      },
    },
    {
      name: "transform_text",
      description: "Add a prefix to text from an earlier recipe step.",
      inputSchema: {
        type: "object",
        properties: {
          text: { type: "string", description: "Text returned by read_text_file." },
          prefix: { type: "string", description: "Text to place before the source text." },
        },
        required: ["text", "prefix"],
      },
      outputSchema: {
        type: "object",
        properties: { transformedText: { type: "string", description: "Text with the prefix applied." } },
        required: ["transformedText"],
      },
    },
    {
      name: "write_text_file",
      description: "Write transformed text to a UTF-8 output file.",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path for the output text file." },
          text: { type: "string", description: "Transformed text from an earlier recipe step." },
        },
        required: ["path", "text"],
      },
      outputSchema: {
        type: "object",
        properties: {
          outputPath: { type: "string", description: "Resolved output file path." },
          bytesWritten: { type: "number", description: "UTF-8 byte count." },
        },
        required: ["outputPath", "bytesWritten"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const args = request.params.arguments ?? {};
    if (request.params.name === "read_text_file") {
      const sourcePath = requiredString(args.path, "path");
      const text = await readFile(sourcePath, "utf8");
      return {
        content: [{ type: "text", text }],
        structuredContent: { sourcePath: path.resolve(sourcePath), text },
      };
    }

    if (request.params.name === "transform_text") {
      const text = requiredString(args.text, "text");
      const prefix = requiredString(args.prefix, "prefix");
      const transformedText = `${prefix}${text}`;
      return {
        content: [{ type: "text", text: transformedText }],
        structuredContent: { transformedText },
      };
    }

    if (request.params.name === "write_text_file") {
      const outputPath = requiredString(args.path, "path");
      const text = requiredString(args.text, "text");
      await writeFile(outputPath, text, "utf8");
      return {
        content: [{ type: "text", text: `Wrote ${Buffer.byteLength(text, "utf8")} bytes to ${outputPath}` }],
        structuredContent: { outputPath: path.resolve(outputPath), bytesWritten: Buffer.byteLength(text, "utf8") },
      };
    }

    return { content: [{ type: "text", text: `Unknown tool: ${request.params.name}` }], isError: true };
  } catch (error) {
    return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
  }
});

await server.connect(new StdioServerTransport());

function requiredString(value, name) {
  if (typeof value !== "string") throw new Error(`${name} must be a string`);
  return value;
}
