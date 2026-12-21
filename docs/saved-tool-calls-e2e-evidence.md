# 已保存工具调用本地端到端证据

命令：`npm run smoke:saved-tool-calls`

入口：构建产物对应的正式 CLI `bin/mcp-bridge`。每条 CLI 命令均由独立 Node.js 子进程执行；本地真实 stdio MCP fixture 记录实际工具参数。命令退出状态：`0`。

以下为本地终端输出（fixture 密钥和临时目录均未输出）：

```text
> mcp-bridge-studio@1.0.0 smoke:saved-tool-calls
> node scripts/smoke_saved_tool_calls.mjs

本地 MCP 实跑通过：保存和列出均未调用工具；不同工具的同名配方互不覆盖；新进程按已保存参数返回结果；临时参数只影响本次调用；删除后无法执行；缺失连接和工具均给出中文提示。

正式入口与独立进程：bin/mcp-bridge；每条命令均启动独立 Node.js 子进程。
保存输出：
已保存「中文问候配方」（工具：echo_other，连接：Saved tool calls smoke fixture）。保存操作未调用 MCP 工具。
保存前提示：
提示：调用参数可能包含敏感内容；保存前请检查参数。连接密钥不会复制到调用预设中。
列出输出：
中文问候配方  工具：echo  连接：saved-tool-calls-smoke-connection
中文问候配方  工具：echo_other  连接：saved-tool-calls-smoke-connection
重新运行的终端结果：
{
  "content": [
    {
      "type": "text",
      "text": "{\"query\":\"请比较第一次与第二次工具调用\",\"page\":2,\"options\":{\"includeDetails\":false,\"language\":\"简体中文\"}}"
    }
  ],
  "structuredContent": {
    "received": {
      "query": "请比较第一次与第二次工具调用",
      "page": 2,
      "options": {
        "includeDetails": false,
        "language": "简体中文"
      }
    }
  }
}

缺失工具错误：
连接「Saved tool calls smoke fixture」当前没有工具「missing_tool」。请检查工具名，并确认 MCP 服务已启动且公开该工具。
缺失连接错误：
未找到连接「saved-tool-calls-smoke-connection」。请先在 Studio 中保存连接配置，或检查 --connection 的连接 ID。
本地服务记录（与各次结果中的 received 参数一致）：
[
  {
    "query": "请比较第一次与第二次工具调用",
    "page": 2,
    "options": {
      "includeDetails": false,
      "language": "简体中文"
    }
  },
  {
    "query": "同名配方的另一个工具",
    "page": 8
  },
  {
    "query": "本次临时查询：检查工具结果",
    "page": 3,
    "options": {
      "includeDetails": true,
      "language": "简体中文"
    }
  },
  {
    "query": "请比较第一次与第二次工具调用",
    "page": 2,
    "options": {
      "includeDetails": false,
      "language": "简体中文"
    }
  }
]
结果文件：.tmp/smoke-saved-tool-calls-result.json
```

结构化结果已随文档保存在 `docs/saved-tool-calls-e2e-result.json`。结果包含保存/列出不触发工具、进程重启后重放、单次覆盖不修改已保存参数、删除阻止执行，以及缺少连接/工具时报错等断言。

## CI 本地重放

2026-12-21 按 `.github/workflows/ci.yml` 的原命令顺序完成本地完整重放，`npm run smoke:tool-catalog` 与工作流其余检查全部通过；该烟测另有三次独立本地通过记录。未跳过或放宽任何测试/断言，也未修改工作流。当前拿不到失败 GitHub Actions job 的原始日志，因而这次重放未能复现或确认该远端失败的具体根因。
