import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const resources = [
  {
    uri: "example://resource-read/guide",
    name: "阅读指南",
    description: "介绍如何体验 MCP 文本资源读取。",
    mimeType: "text/markdown",
    text: "# 阅读指南\n\n这是第一份中文资源。连接 MCP 服务器后，可以先列出资源，再通过 URI 读取这篇简短指南。\n",
  },
  {
    uri: "example://resource-read/checklist",
    name: "出发清单",
    description: "一份独立的中文出发准备清单。",
    mimeType: "text/plain",
    text: "出发前检查：\n1. 带好钥匙。\n2. 关好门窗。\n3. 记得携带水杯。\n",
  },
];

const server = new Server(
  { name: "资源读取示例", version: "1.0.0" },
  { capabilities: { resources: {} } },
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: resources.map(({ text: _text, ...resource }) => resource),
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const resource = resources.find(({ uri }) => uri === request.params.uri);
  if (!resource) {
    throw new Error(`找不到资源：${request.params.uri}`);
  }

  return {
    contents: [{
      uri: resource.uri,
      mimeType: resource.mimeType,
      text: resource.text,
    }],
  };
});

await server.connect(new StdioServerTransport());
