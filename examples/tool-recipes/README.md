# 两步笔记索引示例

`server.mjs` 使用 MCP SDK 和 stdio 传输，提供两个真实工具：`read_notes_directory` 读取目录中的 Markdown 笔记，`write_markdown_index` 根据笔记列表生成 Markdown 索引。

先在仓库根目录运行 `npm ci && npm run dev`，再打开 <http://127.0.0.1:3000>。在连接面板创建 stdio 连接：命令填 `node`，参数填 `examples/tool-recipes/server.mjs`，工作目录设为仓库根目录。

在工具浏览页调用 `read_notes_directory`，将 `directory` 设为 `examples/tool-recipes/notes`；接着调用 `write_markdown_index`，将 `outputPath` 设为 `.tmp/notes-index.md`。从调用结果页记录这两步，在“工具配方”中确认第二步的 `notes` 参数引用第一步的 `structuredContent.notes`，输入配方名称并保存。打开已保存的配方可以修改名称或参数、再次运行；结果区会展示每一步实际发送的参数、返回值和状态。需要重试时，可从失败步骤重新运行。

运行 `node scripts/smoke-tool-recipes.mjs` 可自动启动应用和示例 MCP 服务，并通过浏览器验证配方保存、重开、两次真实调用和 Markdown 索引输出。
