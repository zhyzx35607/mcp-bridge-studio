# MCP 桥接 CI 恢复取证（第三轮）

## 状态与原始失败

原始异常日志和最终提交的远端必需检查仍须取得；本地通过不能替代这两项证据，当前不能宣称 CI 恢复已闭环。

已从 GitHub Actions 原作业页面确认：

| 项目 | 值 |
| --- | --- |
| 原运行编号 | `50554196948` |
| 原完整 head SHA | `3953eb5174b9d8526acfeaf7b0b5a3fce512d1eb` |
| 失败作业 | `verify`，编号 `155989801565` |
| 失败步骤 | 第 14 步 `Run npm run smoke:tool-catalog` |
| 步骤时间（UTC） | `2026-12-19T23:32:50Z` 至 `2026-12-19T23:32:53Z` |
| 首个有效异常原文 | **未取得，不作推断或补写** |

匿名 REST 请求返回 HTTP 403（额度耗尽），原步骤日志端点返回 `Not Found`，网页日志要求登录，当前 `gh` 未认证。页面、响应头和元数据保存在本机忽略目录 `.tmp/ci-recovery-evidence/`。下面的异常是本地故障注入结果，绝非原运行日志。

## 单行修改与因果边界

相对原失败 SHA，`tests/tool-catalog-browser-smoke.mjs` 只新增一行：

```diff
 await sdkPreview.waitFor({ state: "visible" });
+await page.waitForFunction(() => /stdio/i.test(document.querySelector("#tool-catalog-detail .tool-catalog-sdk-connection")?.textContent ?? ""), undefined, { timeout: 30_000 });
 assert.match(await sdkPreview.locator(".tool-catalog-sdk-connection").textContent(), /stdio/i);
```

`public/tool-catalog.js` 先同步渲染“正在生成连接说明…”，再异步请求工具 snippets 并更新连接说明。预览容器可见不表示请求已完成；新增等待针对最终 `stdio` 内容，而非延长固定休眠。30 秒内仍无正确内容就失败，原正则断言仍会执行。

完整性核验：移除新增行后，测试与原失败 SHA 逐字节一致；全部 90 个既有 `assert.*` 调用保留，包括真实工具结果、Python/TypeScript 示例、凭据脱敏、剪贴板、浏览器错误与 HTTP 5xx 断言，没有删除、放宽或跳过。

本地 A/B 实验通过临时 Node 加载器，仅为 `**/greet/snippets` 的真实请求增加 1500 毫秒延迟，不伪造响应，也不改动跟踪文件：

| 对照 | 结果 |
| --- | --- |
| 仅移除新增等待 | 退出 1，在连接说明的原断言处失败 |
| 保留新增等待 | 退出 0，完整浏览器冒烟通过 |

无等待版本的首个异常为：

```text
AssertionError [ERR_ASSERTION]: The input did not match the regular expression /stdio/i. Input:

'正在生成连接说明…'
```

这直接验证新增等待能消除该异步竞态，但缺少原始异常日志，不能据此断言原运行必然因同一异常失败。实验加载器、两份日志与退出码位于上述取证目录的 `catalog-race-*` 文件。

## 真实桥接与无副作用调用

`npm run smoke:mcp-ci-recovery` 启动正式 `src/server.ts`，调用 `/api/playground/connect` 创建 stdio 连接，运行真实 `examples/connection-playground-server.mjs`，再从 `/api/playground/state` 读取发现结果，通过 `/api/playground/tools/greet/call` 调用工具。

正式链路在 `src/connection_playground/router.ts` 使用 `StdioClientTransport`、`client.connect`、`client.listTools` 和 `client.callTool`；没有替换 transport、拦截 API 或使用模拟 MCP 响应。`greet` 的服务端处理器只构造问候语和 JSON，不写文件、不发外部请求。工作台自身的连接配置与调用记录落在临时工作目录，结束后删除。

实际成功输出：

```text
真实发现工具：greet
真实调用输出：{"greeting":"Good day, Ada!","recipient":"Ada","tone":"professional"}
```

随后执行 `tests/mcp-ci-recovery-cleanup-smoke.mjs`：在真实发现完成后注入失败，要求子脚本自行退出 1、未进行工具调用；核验桥接进程组及本地 MCP 子进程均不存在，临时目录为空。请求设置超时，`finally` 负责断开连接、终止进程组和删除目录。故障回归的实际输出为：

```text
故障回归通过：退出码 1，未执行工具调用，桥接进程组与临时目录均已清理。
```

## 最终提交核验记录

本轮将完整成功路径和故障清理回归加入 `.github/workflows/ci.yml`，不移除任何既有检查。提交后必须在干净工作区逐条执行全部 `.github/workflows/*.yml` 的原始 `run` 命令，包括 `npm ci`、浏览器安装、类型检查和所有测试/冒烟。

本机记录目录为 `.tmp/ci-recovery-evidence/<完整最终SHA>/`；`workflow-results.json` 记录完整 SHA、工作流摘要、逐条原命令、时间、退出码和独立日志，同时核对执行前后 HEAD 与工作区状态。该目录明确标注为**本地执行记录，不是 GitHub Actions 检查记录**。暂存差异和源码快照另以 `gitleaks --redact` 扫描；浏览器冒烟继续验证凭据显示与复制内容的脱敏。

推送后仍必须取得与最终完整 SHA 匹配的远端运行、全部必需检查名称及结论；若认证、原始日志或检查记录仍不可取得，应按阻塞交付，不把“已推送”或“本地全绿”表述为“远端 CI 全绿”。
