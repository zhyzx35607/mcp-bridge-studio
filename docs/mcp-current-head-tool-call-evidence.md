# MCP 工具连接与调用脱敏证据

核验日期：2026-12-21。本文记录本地可复核结果；不把本地进程状态或等待超时解释为远端 GitHub Actions 结果。

## 原失败运行：远端信息未核实

- 运行编号：**未核实**。上轮交接摘要提到 `#224`，本轮未能从远端独立确认。
- 原运行地址：**未核实**。基于仓库远端及上述编号构造的候选地址为 `https://github.com/zhyzx35607/mcp-bridge-studio/actions/runs/224`；页面请求返回 HTTP 404，不能作为已核实的原始运行地址。
- 远端事件 `head_sha`：**未核实**。上轮摘要只记录过短前缀 `3953eb5`，本轮未取得 Actions 元数据或日志；不能据此确认完整 SHA。
- 失败步骤：**未核实**。上轮摘要提到 `npm run smoke:tool-catalog`，本轮无法取得远端 job/step 记录。
- 原始异常：**未核实**。未取得失败步骤的原始日志或异常文本，不推断根因。
- 获取限制：本地 `gh auth status` 显示未登录；匿名 Actions API 返回 HTTP 403（API rate limit），网页请求返回 HTTP 404。这些结果只说明本轮无法独立取得记录，不证明远端运行不存在或失败内容为何。

## 本地复现与改动关系

- 本轮修改的是 `scripts/smoke_mcp_current_tool_call.mjs` 中的冒烟证据输出：分页累计 `tools/list` 结果、校验工具清单及 `echo` 参数/返回值，并输出结构化 JSON。没有修改生产连接/调用逻辑，也没有原始远端异常可供逐字复现；因此本地结果不被表述为已证明远端故障根因或修复。
- `npm run smoke:mcp-current-tool-call` 本地通过。它验证当前工作树的真实 MCP 服务和工具调用，属于目标能力的正向检查；远端原异常未取得，无法声称与其完全同因。
- 完整 `.github/workflows/ci.yml` 命令序列：**执行中，结果待补**。

## 独立 MCP 服务调用证据

- `scripts/smoke_mcp_current_tool_call.mjs` 以独立子进程启动 `examples/live-tool-runner-server.mjs`，监听回环地址和动态端口；调用侧使用 `@modelcontextprotocol/sdk` 的 `Client`，通过 `StreamableHTTPClientTransport` 连接，不是 mock 或同进程直接调用。
- 经正式 SDK `listTools`（按返回 cursor 继续分页）发现 `echo`、`intentional_error`；并核对 `echo` schema 要求 `text`。
- 实际调用参数：工具 `echo`，`{"text":"正式 MCP 客户端调用验证：你好，MCP！"}`。
- 实际结果：`isError=false`；`structuredContent` 为 `{"echoed":"正式 MCP 客户端调用验证：你好，MCP！"}`；文本结果与参数原样一致。
- 检查关闭客户端后向子进程发送 `SIGTERM`，并断言服务由检查主动结束。

## 首次连接与重新连接

- `npm run smoke:connection-health` 本地通过，覆盖现有工作台连接入口：保存 stdio MCP 配置、连接真实示例服务、发现 `greet` 并调用；停止服务后状态转为错误并保留原因；服务离线时再次连接失败，应用重启后仍保留失败信息；恢复服务后再次调用现有 `connect` 入口成功，错误被清除并再次发现/调用 `greet`；最后主动断开并清理临时服务。
- 真实调用输出分别为 `Good day, 首次连接!` 和重连后的 `Good day, 恢复连接!`。该检查覆盖可用的重新连接操作，不依赖假响应。

## 相对任务基线的差异

- 任务基线：`3953eb5174b9d8526acfeaf7b0b5a3fce512d1eb`（本地 Git commit；不是已核实的远端 Actions `head_sha`）。核验时提交 `HEAD` 为 `ae5c189bd83a1cbd27ad174df935ee734480737e`。
- 基线到本地 `HEAD` 的 `.github/workflows/` 差异：无；`tests/` 差异：无。本轮工作流保持只读，既有测试目录也未改动；新增/改动的冒烟证据位于 `scripts/`，本证据记录位于 `docs/`。
- 任务基线之前最近一笔工作流改动为 `8535622`，在 CI 中增加 `node scripts/smoke_compare_tool_results.mjs`；该提交已包含在任务基线中，并非本轮改动。相对基线无工作流差异。

## 脱敏检查

- 输出仅使用本地合成的工具参数、工具结果和通用连接错误信息；没有写入凭据、个人访问令牌或远端原始日志。
- 本地工作流全量结果及最终 secret-scan 结果待执行完成后补记。
