import { readdir, readFile, writeFile } from "node:fs/promises";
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
      name: "read_notes_directory",
      description: "读取目录中的 Markdown 笔记，并返回文件名、标题和正文。",
      inputSchema: {
        type: "object",
        properties: { directory: { type: "string", description: "示例笔记目录路径。" } },
        required: ["directory"],
      },
      outputSchema: {
        type: "object",
        properties: {
          directory: { type: "string" },
          notes: {
            type: "array",
            items: {
              type: "object",
              properties: {
                fileName: { type: "string" },
                title: { type: "string" },
                content: { type: "string" },
              },
              required: ["fileName", "title", "content"],
            },
          },
        },
        required: ["directory", "notes"],
      },
    },
    {
      name: "write_markdown_index",
      description: "根据上一步读取的笔记写入 Markdown 索引。",
      inputSchema: {
        type: "object",
        properties: {
          outputPath: { type: "string", description: "索引文件的输出路径。" },
          notes: {
            type: "array",
            description: "读取笔记工具返回的 notes 字段。",
            items: {
              type: "object",
              properties: {
                fileName: { type: "string" },
                title: { type: "string" },
                content: { type: "string" },
              },
              required: ["fileName", "title", "content"],
            },
          },
        },
        required: ["outputPath", "notes"],
      },
      outputSchema: {
        type: "object",
        properties: {
          outputPath: { type: "string" },
          noteCount: { type: "number" },
          markdown: { type: "string" },
        },
        required: ["outputPath", "noteCount", "markdown"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const arguments_ = request.params.arguments ?? {};
    if (request.params.name === "read_notes_directory") {
      const directory = requiredString(arguments_.directory, "directory");
      const entries = await readdir(directory, { withFileTypes: true });
      const notes = await Promise.all(entries
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
        .sort((left, right) => left.name.localeCompare(right.name))
        .map(async (entry) => {
          const content = await readFile(path.join(directory, entry.name), "utf8");
          const title = content.match(/^#\s+(.+)$/m)?.[1]?.trim() || path.parse(entry.name).name;
          return { fileName: entry.name, title, content };
        }));
      const result = { directory: path.resolve(directory), notes };
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        structuredContent: result,
      };
    }

    if (request.params.name === "write_markdown_index") {
      const outputPath = requiredString(arguments_.outputPath, "outputPath");
      const notes = arguments_.notes;
      if (!Array.isArray(notes)) throw new Error("notes must be an array");
      const markdown = [
        "# 笔记索引",
        "",
        ...notes.flatMap((note) => {
          if (!note || typeof note !== "object" || Array.isArray(note)) throw new Error("Each note must be an object");
          const fileName = requiredString(note.fileName, "notes[].fileName");
          const title = requiredString(note.title, "notes[].title");
          const content = requiredString(note.content, "notes[].content");
          return [`## ${title}`, "", `来源：\`${fileName}\``, "", content.trim(), ""];
        }),
      ].join("\n");
      await writeFile(outputPath, markdown, "utf8");
      const result = { outputPath: path.resolve(outputPath), noteCount: notes.length, markdown };
      return {
        content: [{ type: "text", text: `已写入 ${notes.length} 篇笔记的索引：${result.outputPath}` }],
        structuredContent: result,
      };
    }

    return { content: [{ type: "text", text: `未知工具：${request.params.name}` }], isError: true };
  } catch (error) {
    return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
  }
});

await server.connect(new StdioServerTransport());

function requiredString(value, name) {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${name} 必须是非空字符串`);
  return value;
}
