# MCP 工具参数预设示例

此目录提供一个使用 stdio 传输真实 MCP 消息的 Node.js 服务器，用于体验工具参数预设。笔记文件都是专为示例编写的合成内容，不含真实个人信息或凭据。

需要 Node.js 22 或更新版本，并在仓库根目录安装依赖。服务器通过第一个启动参数接收实例标签，未提供时使用 `default`。在 MCP 客户端中建立两个独立连接，分别使用以下命令和参数，即可看到同名工具来自两个不同实例。

```sh
node examples/tool_presets/server.mjs team-a-instance
node examples/tool_presets/server.mjs team-b-instance
```

两个服务器实例都提供 `search_notes` 工具，参数为 `directory` 和 `query`。`directory` 可填写 `team-a` 或 `team-b`，对应 `notes/` 下的示例目录。`query` 会按不区分大小写的子串匹配笔记内容。

调用结果包含 `instance`（启动时提供的实例标签）、`receivedArguments`（服务器实际收到的参数）和 `results`。匹配结果按文件列出，包含行号及文本。比如 `{"directory":"team-a","query":"release"}` 会搜索 `notes/team-a/` 中的文件。

在 MCP 客户端连接表单中将命令设为 `node`，将参数设为 `examples/tool_presets/server.mjs team-a-instance` 或 `examples/tool_presets/server.mjs team-b-instance`，并把仓库根目录设为工作目录。服务器通过标准输入和标准输出收发 MCP 消息。
