# MCP 工具示例导出验证记录

验证日期为 2026-12-11。

- `npm run smoke:tool-snippet-export` 通过。测试从浏览器应用入口连接 `examples/tool-recipes/greeting-server.mjs` 的本地 stdio MCP 服务，并成功调用 `compose_greeting`。
- 本次调用参数为 `{"name":"Mira","style":"warm"}`，工具返回 `Hello, Mira!`。Python 与 TypeScript 示例均包含相同的工具名和参数，并沿用当前 stdio 启动配置。
- 两种语言的示例均隐藏了测试连接凭据，显示 `<填写连接凭据>` 占位符。测试注入的敏感值未出现在生成代码中。
- 浏览器显示 Python 示例并成功复制到剪贴板。切换至 TypeScript 后，示例内容和剪贴板内容也均与生成代码一致。
- `npm run typecheck` 通过。高风险凭据格式扫描和 `git diff --check` 均无命中或错误。
