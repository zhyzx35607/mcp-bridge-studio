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

需要单独运行服务器时，在仓库根目录执行以下命令。它通过标准输入和标准输出传输 MCP 消息。

```sh
node examples/resource-browser/server.mjs
```
