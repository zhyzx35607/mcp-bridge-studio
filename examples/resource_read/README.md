# MCP 中文资源读取示例

这是一个最小的本地 stdio MCP 服务，只提供两份中文文本资源，可用于体验资源列表和按 URI 读取。服务不提供资源模板、订阅或工具；MCP 协议消息走标准输出，示例本身不向标准输出写入日志。

| 名称 | URI | MIME 类型 |
| --- | --- | --- |
| 阅读指南 | `example://resource-read/guide` | `text/markdown` |
| 出发清单 | `example://resource-read/checklist` | `text/plain` |

在仓库根目录安装依赖后，可单独启动服务：

```sh
node examples/resource_read/server.mjs
```

在 Studio 中连接时，命令填写 `node`，参数填写 `examples/resource_read/server.mjs`，工作目录填写仓库根目录。连接后列出资源并读取任一 URI，即可看到对应的中文正文。
