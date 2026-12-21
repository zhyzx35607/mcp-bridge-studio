# MCP 工具连接与调用脱敏证据

核验日期：2026-12-21。此记录区分原始远端失败、当前本地完整 CI 重放和独立 MCP 调用证据；不把不同运行混为同一根因。

## 原始失败运行

- 运行编号：GitHub Actions `#224`；run ID：`50554196948`。
- 运行地址：<https://github.com/zhyzx35607/mcp-bridge-studio/actions/runs/50554196948>。
- 事件 `head_sha`：`3953eb5174b9d8526acfeaf7b0b5a3fce512d1eb`（任务基线）。
- 失败步骤：`npm run smoke:tool-catalog`。
- 脱敏原始异常：**未核实**。当前环境没有 GitHub CLI 登录态；Actions run 与 jobs API 请求均返回 HTTP 403，无法取得失败步骤日志。没有据此猜测异常内容或根因。
- 上述 403 是本轮取证限制，不代表 run 不存在；运行地址、run ID、head SHA 和失败步骤依据本任务已有 Actions 记录，失败步骤原始异常仍未核实。

## 本地 CI 重放

- 严格按 `.github/workflows/ci.yml` 中命令顺序重放；本轮重放执行到末尾，所有 workflow 命令通过，终端最终输出 `CI workflow replay passed all commands.`。
- 本地工作区路径触发 Chromium Unix socket 路径过长，因此设置 `TMPDIR=/tmp` 重放；命令本身及先后次序与 workflow 一致。此前一次未完成的本地重放**不计为通过**；只有本节所述完整重放为绿。
- 原失败步骤 `npm run smoke:tool-catalog` 已在本轮完整重放中通过，但由于原始远端异常未核实，这只证明当前基线后工作树的检查通过，不证明当时失败原因。

## 独立 MCP 服务与真实调用

新增脚本 `scripts/smoke_mcp_current_tool_call.mjs` 启动独立子进程 `examples/live-tool-runner-server.mjs`，再以 `@modelcontextprotocol/sdk` 的正式 `Client` 和 `StreamableHTTPClientTransport` 连接动态回环端口。脚本分页发现 `echo` 与 `intentional_error`，核对 `echo` 必需参数，并真实调用后验证结构化与文本结果；最后断言服务由检查以 `SIGTERM` 结束。

`TMPDIR=/tmp npm run smoke:mcp-current-tool-call` 实跑日志：

```text
{
  "status": "passed",
  "client": "@modelcontextprotocol/sdk Client",
  "transport": "Streamable HTTP",
  "serverProcess": "independent child process",
  "tools": [
    "echo",
    "intentional_error"
  ],
  "call": {
    "arguments": {
      "name": "echo",
      "arguments": {
        "text": "正式 MCP 客户端调用验证：你好，MCP！"
      }
    },
    "result": {
      "isError": false,
      "structuredContent": {
        "echoed": "正式 MCP 客户端调用验证：你好，MCP！"
      },
      "text": "正式 MCP 客户端调用验证：你好，MCP！"
    }
  },
  "serverShutdown": "SIGTERM"
}
MCP 当前工具调用冒烟检查通过：官方 SDK 已发现工具 [echo, intentional_error]，核对 echo 参数与返回结果，并确认本地服务进程按预期退出。
```

## 首次连接与重新连接

`TMPDIR=/tmp npm run smoke:connection-health` 实跑日志：

```text
连接健康冒烟通过，已保存并连接真实 MCP 示例、发现工具并调用 greet。
首次工具输出 Good day, 首次连接!
停止服务后记录失败原因 MCP 连接意外关闭，请检查服务器后重新连接。
离线重连失败且重启应用后保留原因 MCP error -32000: Connection closed
恢复服务后重连成功，清除错误并再次发现、调用 greet，工具输出 Good day, 恢复连接!
主动断开后状态为未连接，最近成功时间已保留，临时服务与存储已清理。
```

这证明现有工作台连接入口可在首次连接后断线、离线重连失败并重启应用的情况下，恢复服务后再次连接、发现及调用 `greet`；不是 mock 响应。

## 修复范围与补丁

原始异常无法取得，而完整 workflow（包括原失败步骤）和两项真实 MCP 端到端检查均通过。故本轮不做无证据的生产连接逻辑改动：当前证据没有定位到生产逻辑缺陷；新增冒烟脚本只把真实 SDK 连接、分页工具发现、实际参数/结果与子进程清理变成可重复断言。若拿到原失败日志，应根据原异常再做最小因果修复，而不是依据本地路径问题盲改产品逻辑。

任务基线：`3953eb5174b9d8526acfeaf7b0b5a3fce512d1eb`。

- 第一次提交：`ae5c189bd83a1cbd27ad174df935ee734480737e`；基线到该提交完整文件差异为 `README.md`、`docs/screenshots/reuse-call-arguments.png`、`package.json`、`scripts/smoke_mcp_current_tool_call.mjs`。
- 第二次提交：`369a108f197fb7238ca103ed5face69ad34d0210`；基线到该提交完整文件差异为 `README.md`、`docs/mcp-current-head-tool-call-evidence.md`、`docs/screenshots/reuse-call-arguments.png`、`package.json`、`scripts/smoke_mcp_current_tool_call.mjs`。
- 两次提交相对任务基线的 `.github/workflows/` 差异均为 **0 个文件**，`tests/` 差异均为 **0 个文件**；这是按提交树直接比较得出的结果，不是根据当前工作树推断。曾被误认为本轮工作流改动的 `8535622` 早于任务基线 `3953eb5`，不属于这两次任务提交。
- 已补交两份 gzip 无损压缩的完整二进制补丁（包含截图差异）：`docs/review-patches/first-task-commit.patch.gz`（解压后 SHA-256 `766a8a773a0944a6674f41f63dc3e324d611708fa5aedcc8754e6e73a874a0b5`）和 `docs/review-patches/second-task-commit.patch.gz`（解压后 SHA-256 `518975404b99301b335732742dcf388e99130eee7bad6fa720a469c11261fc19`）。两份均为任务基线到对应提交的完整 `git diff --binary`，不是摘要；已分别解压并应用到独立基线工作树，核对生成的 Git tree 与对应任务提交完全一致。
- 重建补丁的命令：

```sh
git diff --binary 3953eb5174b9d8526acfeaf7b0b5a3fce512d1eb ae5c189bd83a1cbd27ad174df935ee734480737e | gzip -n > docs/review-patches/first-task-commit.patch.gz
git diff --binary 3953eb5174b9d8526acfeaf7b0b5a3fce512d1eb 369a108f197fb7238ca103ed5face69ad34d0210 | gzip -n > docs/review-patches/second-task-commit.patch.gz
```

校验和应用时先以 `gzip -dc docs/review-patches/first-task-commit.patch.gz`（或 `second-task-commit.patch.gz`）解压，再交给 `git apply`。

## 脱敏核验

新增脚本实跑日志仅含合成调用参数/结果和通用连接错误，没有输出连接配置或凭据。`gitleaks detect --no-git --redact --no-banner --source .` 对当前工作树扫描无发现；`git diff --check` 无空白错误。
