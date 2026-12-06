# 两步笔记索引示例

`server.mjs` 使用真实的 MCP SDK 和 stdio 传输，提供两个工具。`read_notes_directory` 读取 `notes/` 中的 Markdown 文件，`write_markdown_index` 根据第一步返回的 `notes` 字段生成索引文件。

在应用的连接面板中创建本地 stdio 连接，命令填写 `node`，参数填写 `examples/tool-recipes/server.mjs`，工作目录填写仓库根目录。打开“工具配方”后添加两个工具步骤，将第一步的 `structuredContent.notes` 映射到第二步的 `notes`，并分别为笔记目录和索引文件填写固定路径。保存配方后即可重开，并在每次实际调用前检查参数。

运行 `node scripts/smoke-tool-recipes.mjs` 可启动应用和示例 MCP 服务器，在浏览器中保存、重开并运行两步配方，最后检查生成的 Markdown 索引。
