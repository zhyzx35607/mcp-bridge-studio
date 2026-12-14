# 常用工具参数预设：只读文本文件

本例提供一个通过 stdio 连接的只读 MCP 工具 `read_sample_text_file`，用于演示如何把一组参数保存在工具表单现有的“常用参数预设”中，之后再填回同一工具表单。它不是新的配方、工作流或调用模板功能。

服务器启动时会在操作系统临时目录创建两份 UTF-8 样例文件；工具只允许读取清单内的相对路径，不接受任意目录或绝对路径，也不提供写文件工具。可选路径为 `welcome.txt` 和 `notes/recipe.md`。

## 冷安装与开发启动

需要 Node.js 22 或更新版本。在仓库根目录冷安装依赖：

```sh
npm ci
```

随后从仓库根目录启动 Studio：

```sh
npm run dev
```

在浏览器打开 <http://127.0.0.1:3000>。

## 连接并调用示例

在连接面板新建 stdio 连接。工作目录设为本地仓库根目录，这样相对参数 `examples/tool-call-recipe/server.mjs` 会从仓库根目录解析。工具的 `path` 参数则是示例服务器内部允许读取的相对路径，与连接工作目录无关。

| 字段 | 值 |
| --- | --- |
| 名称 | 文本文件读取示例 |
| 连接类型 | stdio |
| 命令 | `node` |
| 参数 | `examples/tool-call-recipe/server.mjs` |
| 工作目录 | 仓库根目录的绝对路径 |

连接后，在工具目录打开 `read_sample_text_file`，将必填参数 `path` 设为 `welcome.txt`，点击“运行工具”查看真实返回内容。也可将它设为 `notes/recipe.md`；工具只接受这两个预先创建的样例路径。

## 保存、重启与恢复

在同一工具表单点击“保存当前参数”，输入名称（例如“欢迎文档”）。预设按服务器和工具区分，保存在 Studio 启动工作目录下的 `.tmp/tool-form-presets.json`；本例从仓库根目录启动，因此对应仓库根目录下的 `.tmp/tool-form-presets.json`。已保存的常用连接也保存在该 Studio 工作目录下的 `.tmp/connection-playground-profiles.json`。

关闭 Studio 后，从仓库根目录再次执行 `npm run dev`。在“常用连接”中点击已保存连接的“打开工具”，再从工具目录打开 `read_sample_text_file`；在“常用参数预设”中选择刚才的名称并点击“填入参数”。这一步只填表，不会自动调用工具。将 `path` 改为 `notes/recipe.md`，检查参数后明确点击“运行工具”，即可读取另一份样例。也可在“调用记录”中将已有调用另存为预设。

示例服务器将执行日志追加到它启动时的当前工作目录下的 `tool-call-recipe-executions.jsonl`；按本例配置，该文件位于仓库根目录。每行记录时间、工具名、结果状态，以及成功时的路径和读取字节数，或失败时的错误码；不记录文件正文。样例文本本身创建在操作系统临时目录，服务器退出时会清理该目录。

## 浏览器冒烟检查

通用工具表单预设冒烟命令可验证保存、重命名、页面刷新后恢复、填入、修改、真实调用和删除；它使用通用表单测试工具，不会连接本例的 `read_sample_text_file`：

```sh
npm run smoke:tool-form-presets
```

该冒烟会刷新浏览器页面，但不会停止并重启 Studio 进程。本例还提供专用的真实浏览器重启检查：

```sh
npm run smoke:tool-call-recipe
```

该命令会启动真实 Studio 和本地示例 MCP 服务器，通过页面保存连接、首次调用和参数预设，停止并重启 Studio，再重新连接并恢复预设。它会确认恢复时没有新调用，随后修改路径并明确运行工具，核对两次结果和服务器执行记录。浏览器截图、完成日志、执行记录和退出码保存在 `.tmp/tool-call-recipe-smoke-artifacts/`。`npm run smoke:tool-call-presets` 测的是独立的“调用模板”功能；`npm run smoke:tool-recipes` 测的是多步骤“工具配方”，两者都不等同于本例的单工具参数预设流程。

本次验证的脱敏截图、浏览器日志、执行记录、结果摘要、Studio 输出和退出码已归档在 [`verification/2026-12-14/`](verification/2026-12-14/)。
