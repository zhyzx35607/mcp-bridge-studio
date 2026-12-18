// Install dependency: npm install @modelcontextprotocol/sdk
// Required environment variables are read before connecting; set each named below.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

function requiredEnv(name) {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error("Missing required environment variable: " + name);
  }
  return value;
}

const url = new URL("http://127.0.0.1:37113/mcp");
const queryParameters = [
  [
    "api_key",
    "MCP_QUERY_API_KEY"
  ]
];
for (const [name, environmentName] of queryParameters) {
  url.searchParams.append(name, requiredEnv(environmentName));
}
const headers = new Headers();

const client = new Client({ name: "mcp-client", version: "1.0.0" });
const transport = new StreamableHTTPClientTransport(url);

try {
  await client.connect(transport);
  const result = await client.callTool({ name: "inspect_nested_request", arguments: {
  "request": {
    "user": {
      "displayName": "林雪 🌨️",
      "locale": "zh-CN"
    },
    "tasks": [
      {
        "id": "工单-42",
        "labels": [
          "待处理",
          "🧪"
        ],
        "metadata": {
          "source": "浏览器",
          "priority": 2
        }
      },
      {
        "id": "工单-43",
        "labels": [
          "完成"
        ],
        "metadata": {
          "source": "手动",
          "priority": 1
        }
      }
    ],
    "note": "请检查嵌套参数是否完整传递。"
  }
} });
  console.log(JSON.stringify(result, null, 2));
} finally {
  await client.close();
}