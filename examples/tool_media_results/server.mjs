import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const directory = path.dirname(fileURLToPath(import.meta.url));
const imageFilename = "暮色山谷.png";
const audioFilename = "提示音.wav";
const [imageData, audioData] = await Promise.all([
  readFile(path.join(directory, "assets", imageFilename)),
  readFile(path.join(directory, "assets", audioFilename)),
]);

const server = new Server(
  { name: "tool-media-results-example", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "show_media_gallery",
      description: "按文字、图片、文字、音频的顺序返回一组本地原创媒体，供预览、播放和下载。",
      inputSchema: {
        type: "object",
        properties: {
          caption: { type: "string", description: "可选的文字说明，会放在图片与音频之间。" },
        },
      },
    },
    {
      name: "get_text_note",
      description: "只返回一段普通文字，用于检查纯文本工具结果。",
      inputSchema: { type: "object", properties: {} },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: supplied = {} } = request.params;
  if (name === "show_media_gallery") {
    const caption = typeof supplied.caption === "string" && supplied.caption.trim()
      ? supplied.caption.trim()
      : "暮色山谷插画之后，是一段由正弦波合成的三音提示音。";
    return {
      content: [
        { type: "text", text: "原创媒体示例：每个内容块都按服务器返回顺序显示。" },
        { type: "image", mimeType: "image/png", data: imageData.toString("base64"), _meta: { filename: imageFilename } },
        { type: "text", text: caption },
        { type: "audio", mimeType: "audio/wav", data: audioData.toString("base64"), _meta: { filename: audioFilename } },
      ],
    };
  }

  if (name === "get_text_note") {
    return {
      content: [{ type: "text", text: "纯文字工具结果仍可按普通 MCP 文本内容查看。" }],
    };
  }

  return {
    content: [{ type: "text", text: `未知工具：${name}` }],
    isError: true,
  };
});

await server.connect(new StdioServerTransport());
