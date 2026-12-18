# MCP 资源浏览示例

这个本地 stdio 服务器提供文件文档、JSON、一个参数化资源和一个只读工具。需要 Node.js 22 或更新版本，并在仓库根目录安装依赖。

在 Studio 的连接表单中填写以下信息后连接。

| 字段 | 值 |
| --- | --- |
| 名称 | 资源浏览示例 |
| 命令 | `node` |
| 参数 | `examples/resource-browser/server.mjs` |
| 工作目录 | 仓库根目录 |

打开“资源浏览器”即可搜索和阅读资源。

| 名称 | 地址 | 内容 |
| --- | --- | --- |
| 入门指南 | `docs://resource-browser/guide` | Markdown 文件 |
| 阅读笔记 | `docs://resource-browser/notes` | 普通文本文件 |
| 服务信息 | `docs://resource-browser/status` | JSON 文件 |
| 二进制附件 | `docs://resource-browser/archive.bin` | 可下载的五字节附件 |
| 人物档案 | `docs://resource-browser/people/{name}` | 填写姓名后生成 JSON |

修改 `docs/入门指南.md` 并保存，然后重新打开资源，即可看到最新文字。每次 `resources/read` 都会重新读取文件。

“工具目录”中的 `read_guide` 无需参数，会读取同一份指南文件，可用于验证工具调用。

这是可独立启动的本地 MCP 示例服务，不需要先启动 Studio。需要 Node.js 22 或更新版本，并在仓库根目录安装项目依赖；在单独终端执行以下命令即可启动 stdio 服务（进程保持运行，MCP 客户端通过标准输入和标准输出与它通信）：

```sh
node examples/resource-browser/server.mjs
```

在 Studio 中添加连接时使用上表中的 `node` 命令、脚本参数和仓库根目录。要同时启动工作台并自动连接此示例，可在另一个终端运行 `npm run resource-browser:demo`。

## 端到端证据

从仓库根目录运行 `RESOURCE_BROWSER_ARTIFACT_DIR=docs/screenshots/resource-browser PLAYWRIGHT_BROWSERS_PATH="$PWD/.tmp/playwright" npm run smoke:resource-browser`，可用 Chromium 与三个真实 stdio MCP fixture 重新生成下列截图和原始 JSON-RPC 调用记录。冒烟断言核对请求及对应响应、未声明资源能力时不发送资源请求、失败读取、空列表与二进制内容，并确认包含 `<script>` 和事件处理器的资源正文按文本显示且不执行。

- `docs/screenshots/resource-browser/protocol-calls.jsonl`：stdio 传输上观察到的 MCP 请求与服务端 JSON-RPC 响应，包含资源列表、正文、失败响应及初始化能力声明。
- `docs/screenshots/resource-browser/resource-list.png`：可浏览资源列表。
- `docs/screenshots/resource-browser/text-resource.png`：读取后的正文。
- `docs/screenshots/resource-browser/safe-text-resource.png`：含脚本标记的正文以惰性文本呈现。
- `docs/screenshots/resource-browser/no-resource-capability.png`：服务未声明资源能力。
- `docs/screenshots/resource-browser/empty-list.png`：服务声明能力但返回空列表。
- `docs/screenshots/resource-browser/read-failure.png`：资源读取失败反馈。
- `docs/screenshots/resource-browser/binary-no-preview.png`：二进制资源无在线预览提示。
