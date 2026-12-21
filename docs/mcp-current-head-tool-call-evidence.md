# MCP 工具目录失败与真实调用脱敏证据

核验日期：2026-12-21。本记录只描述本轮可核实的失败运行、当前工作树的本地重放和独立 MCP 真实调用，不把不同运行或不同提交混为同一根因。

## 原始失败运行

- Workflow：`CI`；Job：`verify`；run ID：`50752057195`；job ID：`156610999560`。
- 完整事件提交号（`head_sha`）：`82657f2d8de053634e061a523ba0028e60cb3a56`。
- 失败步骤：`npm run smoke:tool-catalog`，退出码为 `1`。
- 首个有效异常、完整堆栈和脱敏后的原始步骤日志：**未核实**。当前匿名环境读取 GitHub Actions run、job 及日志 API 均返回 HTTP `403`，没有可引用的日志正文，因此不猜测历史异常或根因。
- 本地 `npm ci` 之前出现过依赖缺失也不能证明该历史 CI 的原因；依赖安装后的结果另行记录在本地重放部分。

## 本地 CI 重放

- 严格按 `.github/workflows/ci.yml` 中 `verify` job 的 `run` 命令及原有顺序重放，包含 `npm ci`、浏览器安装/启动检查、类型检查、全部测试与冒烟命令，直至 `npm run smoke:local-tool`。
- 由于工作区绝对路径导致 Chromium Unix socket 路径过长，仅设置 `TMPDIR=/tmp`；没有增设等待、吞掉异常、跳过检查或改变 workflow 命令和顺序。
- 完整重放最终输出：`CI workflow replay passed all commands.`。其中历史失败步骤 `npm run smoke:tool-catalog` 已通过；这证明当前补丁后的检查为绿，不把它倒推为历史失败的已核实根因。

## 独立 MCP 服务与实际调用

`scripts/smoke_mcp_tool_catalog_recovery.mjs` 以独立子进程启动 `examples/live-tool-runner-server.mjs`，通过官方 `@modelcontextprotocol/sdk` `Client` 和 `StreamableHTTPClientTransport` 连接本机临时端口。脚本分页发现两个工具，先验证真实 MCP 错误响应，再带参数调用 `echo`；随后解析服务端 stdout，核对服务端实收参数与客户端发送参数一致，并核对结构化结果和文本结果。最后由检查主动以 `SIGTERM` 结束服务进程。

执行命令：

```sh
TMPDIR=/tmp npm run smoke:mcp-tool-catalog-recovery
```

本次脱敏实跑日志：

```json
{
  "status": "passed",
  "client": "@modelcontextprotocol/sdk Client",
  "transport": "Streamable HTTP",
  "serverProcess": "independent child process",
  "tools": [
    "echo",
    "intentional_error"
  ],
  "errorCall": {
    "isError": true,
    "text": "这是示例服务器有意返回的工具错误。"
  },
  "successfulCall": {
    "arguments": {
      "name": "echo",
      "arguments": {
        "text": "目录恢复后，正式 MCP 客户端调用成功。"
      }
    },
    "serverReceived": {
      "name": "echo",
      "arguments": {
        "text": "目录恢复后，正式 MCP 客户端调用成功。"
      }
    },
    "clientResult": {
      "isError": false,
      "structuredContent": {
        "echoed": "目录恢复后，正式 MCP 客户端调用成功。"
      },
      "text": "目录恢复后，正式 MCP 客户端调用成功。"
    }
  },
  "serverLog": "Live tool runner MCP example: http://127.0.0.1:36961/mcp (Streamable HTTP)\n{\"event\":\"mcp_tool_call_received\",\"name\":\"echo\",\"arguments\":{\"text\":\"目录恢复后，正式 MCP 客户端调用成功。\"}}",
  "serverShutdown": "SIGTERM"
}
```

日志中的 `serverReceived.arguments` 与 `successfulCall.arguments.arguments` 完全一致，`clientResult` 同时包含结构化回显和文本回显；这不是 mock 返回值。`smoke:tool-catalog` 已正式串入同一恢复检查，不能只通过浏览器目录检查而遗漏真实连接和调用。

## 连接健康回归

`TMPDIR=/tmp npm run smoke:connection-health` 仍通过首次连接、断线、离线重连失败、重启后恢复服务并再次发现/调用 `greet` 的真实本地 MCP 流程。该检查输出的关键结果为：

```text
连接健康冒烟通过，已保存并连接真实 MCP 示例、发现工具并调用 greet。
停止服务后记录失败原因 MCP 连接意外关闭，请检查服务器后重新连接。
离线重连失败且重启应用后保留原因 MCP error -32000: Connection closed
恢复服务后重连成功，清除错误并再次发现、调用 greet，工具输出 Good day, 恢复连接!
主动断开后状态为未连接，最近成功时间已保留，临时服务与存储已清理。
```

## 修复范围

- `examples/live-tool-runner-server.mjs` 输出 `mcp_tool_call_received` JSON 行，留下服务端实际收到的工具名和参数证据。
- `scripts/smoke_mcp_tool_catalog_recovery.mjs` 使用正式 SDK、独立进程、分页工具发现、错误后恢复调用、服务端参数核对和明确的进程退出断言。
- `package.json` 新增 `smoke:mcp-tool-catalog-recovery`，并将其接入正式 `smoke:tool-catalog` 入口。
- `README.md` 补充冷环境安装、首次真实调用和证据说明；移除无关生成文件 `.config/google-chrome-for-testing/Crash Reports/settings.dat`，并恢复无关截图变更。
- 由于远端历史首个异常仍未核实，本补丁不声称修复了一个无法证明的生产逻辑根因；可复核的正式入口缺口已由上述独立真实调用检查覆盖。

## 脱敏与完整性

- `git diff --check` 通过。
- `gitleaks detect --no-git --redact --no-banner --source .` 无发现。
- 真实调用日志只含合成参数、工具结果、回环地址和通用错误文本，不含连接配置、令牌或其他凭据。
- 推送后必须以最终提交的完整 `head_sha` 分别执行 `git rev-parse HEAD`、`git ls-remote origin refs/heads/ai/auto-20261221-mcp-tool-catalog-current-failure-r`，再核对该 SHA 对应的全部必需 GitHub 检查；此前超时日志中的命令清单不作为通过证据。
