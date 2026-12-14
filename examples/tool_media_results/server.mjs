import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const directory = path.dirname(fileURLToPath(import.meta.url));
const imageFilename = "暮色山谷.png";
const audioFilename = "提示音.wav";
const unsupportedAudioFilename = "短音符.caf";
const [imageData, audioData, unsupportedAudioData] = await Promise.all([
  readFile(path.join(directory, "assets", imageFilename)),
  readFile(path.join(directory, "assets", audioFilename)),
  readFile(path.join(directory, "assets", unsupportedAudioFilename)),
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
          includeUnsupportedContent: { type: "boolean", description: "可选地在结果末尾加入未知内容类型和无法解码的图片，用于检查回退显示。" },
        },
      },
    },
    {
      name: "get_text_note",
      description: "只返回一段普通文字，用于检查纯文本工具结果。",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "get_unsupported_audio",
      description: "返回一段合成的 CAF 短音频，供检查浏览器不支持播放的音频仍可下载。",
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
    const content = [
      { type: "text", text: "原创媒体示例：每个内容块都按服务器返回顺序显示。" },
      { type: "image", mimeType: "image/png", data: imageData.toString("base64"), _meta: { filename: imageFilename } },
      { type: "text", text: caption },
      { type: "audio", mimeType: "audio/wav", data: audioData.toString("base64"), _meta: { filename: audioFilename } },
    ];
    if (supplied.includeUnsupportedContent === true) {
      content.push(
        {
          type: "resource_link",
          name: "外部示例资源",
          uri: "https://example.invalid/resource",
          mimeType: "text/html",
          description: "此资源地址只用于验证工具结果不会自动访问外部地址。",
        },
        {
          type: "resource",
          resource: {
            uri: "urn:tool-media-results:embedded-html",
            mimeType: "text/html",
            text: '<img src="https://example.invalid/pixel.png" onerror="window.__mcpResourceExecuted=true"><script>window.__mcpResourceExecuted=true</script>',
          },
        },
        { type: "image", mimeType: "image/png", data: "YQ==", _meta: { filename: "损坏的图片.png" } },
      );
    }
    return { content };
  }

  if (name === "get_text_note") {
    return {
      content: [{ type: "text", text: "纯文字工具结果仍可按普通 MCP 文本内容查看。" }],
    };
  }

  if (name === "get_unsupported_audio") {
    return {
      content: [{ type: "audio", mimeType: "audio/x-caf", data: unsupportedAudioData.toString("base64"), _meta: { filename: unsupportedAudioFilename } }],
    };
  }

  return {
    content: [{ type: "text", text: `未知工具：${name}` }],
    isError: true,
  };
});

await server.connect(new StdioServerTransport());
