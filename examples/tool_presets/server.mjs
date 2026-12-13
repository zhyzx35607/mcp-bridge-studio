import { readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const notesRoot = await realpath(fileURLToPath(new URL("./notes/", import.meta.url)));
const noteDirectories = (await readdir(notesRoot, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const instanceTag = process.argv[2]?.trim() || "default";

const server = new Server(
  { name: `tool-presets-example-${instanceTag}`, version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: "search_notes",
    title: "搜索笔记",
    description: "在指定的示例笔记目录中搜索文本，并返回实际收到的参数和服务器实例标签。",
    inputSchema: {
      type: "object",
      properties: {
        directory: {
          type: "string",
          description: "要搜索的笔记目录，可选 team-a 或 team-b。",
          enum: noteDirectories,
        },
        query: {
          type: "string",
          description: "要在笔记中查找的文本，不区分大小写。",
        },
      },
      required: ["directory", "query"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name !== "search_notes") {
    return { isError: true, content: [{ type: "text", text: `未知工具：${request.params.name}` }] };
  }

  const receivedArguments = request.params.arguments ?? {};
  const { directory, query } = receivedArguments;
  let error;
  if (typeof directory !== "string" || !noteDirectories.includes(directory)) {
    error = `directory 必须是以下目录之一：${noteDirectories.join("、")}`;
  } else if (typeof query !== "string" || !query.trim()) {
    error = "query 不能为空";
  }

  if (error) {
    const result = { instance: instanceTag, receivedArguments, error };
    return {
      isError: true,
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
    };
  }

  const directoryPath = path.join(notesRoot, directory);
  const entries = await readdir(directoryPath, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile() && /\.(md|txt)$/i.test(entry.name));
  const normalizedQuery = query.toLocaleLowerCase();
  const results = [];

  for (const file of files) {
    const contents = await readFile(path.join(directoryPath, file.name), "utf8");
    const matches = contents.split(/\r?\n/)
      .map((text, index) => ({ line: index + 1, text }))
      .filter((line) => line.text.toLocaleLowerCase().includes(normalizedQuery));
    if (matches.length > 0) results.push({ file: file.name, matches });
  }

  const result = { instance: instanceTag, receivedArguments, results };
  return {
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    structuredContent: result,
  };
});

await server.connect(new StdioServerTransport());
