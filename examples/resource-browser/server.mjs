import { readFile } from "node:fs/promises";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const documents = [
  {
    uri: "docs://resource-browser/guide",
    name: "入门指南",
    description: "来自本地文件的 Markdown 文档，修改文件后重新打开即可看到更新。",
    mimeType: "text/markdown",
    file: "入门指南.md",
  },
  {
    uri: "docs://resource-browser/notes",
    name: "阅读笔记",
    description: "普通文本资源，可阅读、复制和下载。",
    mimeType: "text/plain",
    file: "阅读笔记.txt",
  },
  {
    uri: "docs://resource-browser/status",
    name: "服务信息",
    description: "从文件读取的 JSON 资源。",
    mimeType: "application/json",
    file: "服务信息.json",
  },
];
const archiveUri = "docs://resource-browser/archive.bin";
const templatePrefix = "docs://resource-browser/people/";
const readDocument = (file) => readFile(new URL(`./docs/${file}`, import.meta.url), "utf8");

const server = new Server(
  { name: "资源浏览示例", version: "1.0.0" },
  { capabilities: { resources: {}, tools: {} } },
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    ...documents.map(({ file: _file, ...resource }) => resource),
    {
      uri: archiveUri,
      name: "二进制附件",
      description: "用于验证未知格式提示与原始文件下载。",
      mimeType: "application/octet-stream",
    },
  ],
}));

server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
  resourceTemplates: [{
    uriTemplate: `${templatePrefix}{name}`,
    name: "人物档案",
    description: "填写姓名，读取由服务器生成的 JSON 档案，支持中文。",
    mimeType: "application/json",
  }],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const { uri } = request.params;
  const document = documents.find((candidate) => candidate.uri === uri);
  if (document) {
    return { contents: [{ uri, mimeType: document.mimeType, text: await readDocument(document.file) }] };
  }
  if (uri === archiveUri) {
    return {
      contents: [{ uri, mimeType: "application/octet-stream", blob: Buffer.from([0, 1, 2, 3, 255]).toString("base64") }],
    };
  }
  if (uri.startsWith(templatePrefix) && /^[^/?#]+$/.test(uri.slice(templatePrefix.length))) {
    const name = decodeURIComponent(uri.slice(templatePrefix.length));
    if (!name.trim()) throw new Error("请填写姓名。");
    return {
      contents: [{
        uri,
        mimeType: "application/json",
        text: `${JSON.stringify({ name, message: `你好，${name}！`, source: "资源浏览示例" }, null, 2)}\n`,
      }],
    };
  }
  throw new Error(`找不到资源 ${uri}`);
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: "read_guide",
    title: "读取入门指南",
    description: "读取本地入门指南的最新内容，用于体验工具目录中的真实工具调用。",
    inputSchema: { type: "object", properties: {} },
  }],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name !== "read_guide") {
    return { isError: true, content: [{ type: "text", text: `找不到工具 ${request.params.name}` }] };
  }
  return { content: [{ type: "text", text: await readDocument("入门指南.md") }] };
});

await server.connect(new StdioServerTransport());
