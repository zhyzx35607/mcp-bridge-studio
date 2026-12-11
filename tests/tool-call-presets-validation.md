# MCP 工具调用模板真实服务器验证记录

验证日期为 2026-12-11。运行 `npm run smoke:tool-call-presets`，Playwright 通过页面连接本地真实 MCP stdio 示例服务器 `examples/tool-forms-server.mjs`。该服务器使用 `@modelcontextprotocol/sdk` 的 `StdioServerTransport`，端到端流程未替换 MCP 客户端、工具或响应。

冒烟测试通过页面保存 `echo_schema` 模板、填写 `message` 变量、执行模板、查看结果详情和调用历史，并重启应用读取持久化数据。测试断言服务器实际收到的 JSON、历史记录参数及结果逐字段一致，查看结果详情不会再次执行模板。它也检查连接响应、连接配置文件、模板响应和文件、执行响应、调用历史、重启后的响应及浏览器文本没有暴露随机生成的连接密钥或 `apiKey` 字段。

本次通过时的标准输出为：

```json
{
  "serverId": "tool-call-presets-e2e-smoke",
  "toolName": "echo_schema",
  "presetId": "bb9f1421-cece-4b9c-8ebf-2e659162b519",
  "historyCallId": "2822bba4-dee4-487b-9d64-df654b2a9d24",
  "status": "success",
  "received": {
    "text": "重启后也能重复执行的参数",
    "count": 2,
    "enabled": true,
    "mode": "快速",
    "labels": ["日常"],
    "nested": {"region": "华东", "weight": 1.5}
  },
  "persistedAfterRestart": true,
  "connectionSecretExposed": false
}
```
