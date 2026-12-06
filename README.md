# MCP Bridge Studio

MCP Bridge Studio 用于连接本地 stdio 或 Streamable HTTP MCP 服务器，浏览工具与资源，并在浏览器中试用工具。它还提供两步工具配方，方便把常用的“读取资料，再生成索引”等操作保存下来重复运行。

## 安装与启动

需要 Node.js 22 或更新版本。在仓库根目录安装依赖并启动：

```sh
npm ci
npm run dev
```

打开 <http://127.0.0.1:3000>。在工具调试页选择示例服务器连接预设，即可连接随附的 stdio 示例服务器。也可以手动填写以下连接信息：

| 字段 | 值 |
| --- | --- |
| 名称 | Greeting example |
| 命令 | `node` |
| 参数 | `examples/connection-playground-server.mjs` |
| 工作目录 | 仓库根目录 |

连接后，选择 `greet` 工具，输入姓名并选择语气即可查看真实调用结果、JSON-RPC 请求和执行耗时。示例服务器还提供可读取的欢迎资源。

## 两步工具配方

打开工作区中的“工具配方”页面，从当前 MCP 连接选择两个工具。每个步骤都可以填写固定参数，也可以把前一步返回的字段映射到后一步的输入。保存后可以重新打开配方、填写运行参数并查看两步各自的实际输入和结果。执行第二步前，界面会展示即将发送的参数，确认后才会进行 MCP 调用。

仓库中的本地示例服务器会读取示例笔记目录，并将第一步结果用于生成 Markdown 索引。启动应用后，在连接表单填写以下信息：

| 字段 | 值 |
| --- | --- |
| 名称 | Tool recipes example |
| 命令 | `node` |
| 参数 | `examples/tool-recipes/server.mjs` |
| 工作目录 | 仓库根目录 |

连接后打开“工具配方”，选择读取笔记和写入索引的两个工具，将读取结果字段映射到索引内容参数，保存配方后运行。配方会保存在应用数据目录中，生成的索引写入所填路径。完整浏览器流程可通过以下命令验证：

```sh
node scripts/smoke-tool-recipes.mjs
```

## 工具目录

在工具调试页保存连接配置，然后打开“工具目录”，即可在保留当前会话的同时连接其他已保存的 MCP 服务器。目录支持搜索工具名称、描述、输入字段和标签，并在当前浏览器中保存收藏与最近调用。选择工具可查看输入定义、必填项、示例值，并复制 JSON 或 TypeScript 调用。选择“运行工具”会通过桥接服务调用所选工具，选择“在工具调试页打开”会将服务器和工具交给现有参数表单。

运行工具目录检查：

```sh
npm run test:tool-catalog
npm run smoke:tool-catalog
```

## 阅读包

连接 MCP 服务器后，在工作区导航中打开“阅读包”。添加文本或 Markdown 资源后，可以预览实际内容、调整章节标题和顺序，并将阅读包保存在本地。导出为独立 HTML 阅读器或 Markdown 文档包时，会包含目录，以及每篇文档对应的服务器和资源 URI。

随附的笔记文件位于 `examples/resource-packs/library/`。可从 Explorer 连接 `examples/resource-packs/server.mjs`，也可运行浏览器 Smoke 检查：

```sh
npm run smoke:resource-packs
```

## 资源阅读器

在工具调试页连接服务器并打开“资源阅读器”，即可浏览资源和资源模板。选择资源可读取内容，选择模板后填写 URI 参数即可生成资源地址。阅读器支持文本、Markdown、JSON 和常见图片，也可在文档中查找文字、复制内容或 URI、下载原始内容。最近打开的资源会保留为工作区链接。

工作区 CLI 使用 Studio 最近保存的连接配置，配置文件位于 `.tmp/connection-playground-profiles.json`。先启动 Studio 并连接服务器，再构建 CLI：

```sh
npm run build
PATH="$PWD/bin:$PATH" mcp-bridge resources list
mcp-bridge resources read 'example://resource-reader/people/Ada'
```

在命令末尾添加 `--json` 可输出 JSON。`resources list` 会按服务器提供的分页信息读取全部资源和模板。

如需连接随附的资源示例，在连接表单填写命令 `node`、参数 `examples/resource-reader/server.mjs` 和仓库根目录作为工作目录。连接后打开“资源阅读器指南”可阅读 Markdown 文档，“人物档案”模板接受 `Ada` 等姓名并返回 JSON。端到端检查命令如下：

```sh
node scripts/smoke-resource-reader.mjs
```

## 连接其他服务器

stdio 连接需要可执行命令、逐行填写的参数和可选工作目录。Streamable HTTP 连接需要选择 HTTP 并填写服务地址。连接配置保存在当前工作区，可从浏览器中保存并重新连接。

MCP Bridge Studio 也可将单个 stdio 服务器通过 Streamable HTTP 暴露给 MCP 客户端。以下文件系统示例只开放指定目录：

```sh
npm run dev -- --demo examples/sample-files
```

打开 <http://127.0.0.1:3000>。可在 `--demo` 后指定其他目录的绝对路径。桥接端点为 <http://127.0.0.1:3000/mcp>。设置环境变量 `PORT` 可更改本地端口，服务器默认绑定到 `127.0.0.1`。

## 导入 OpenAPI 描述

导入器可将 OpenAPI 3.x 文档转换为按标签分组的 MCP 工具。先在一个终端启动 Pet Store 示例服务：

```sh
node examples/petstore-server.mjs
```

然后在另一个终端构建 CLI 并启动桥接服务：

```sh
npm ci
npm run build
PATH="$PWD/bin:$PATH" mcp-bridge import-openapi examples/petstore.yaml --serve --port 7331
```

CLI 接受本地 YAML 或 JSON 文件，也可读取 OpenAPI 文档 URL。随附 Pet Store 文档会生成 `list_pets`、`get_pet` 和 `create_pet` 工具，并带有查询、路径、请求头和 JSON 请求体参数。桥接端点为 <http://127.0.0.1:7331/mcp>。

也可以启动 `npm run dev` 并打开 **OpenAPI**，选择本地文件或 URL，再选择 **Preview operations** 预览操作。选择一项操作即可查看生成的输入、试调用 API 并查看 HTTP 请求和响应。成功试调用后可启用 MCP 桥接。

## 多步骤工作流

“多步骤工作流”支持保存由多个 MCP 工具组成的流程，并声明流程输入。参数可使用 `{ "$input": "filePath" }` 或 `{ "$step": "read", "path": "structuredContent.content" }` 引用流程输入和前序步骤结果。运行时会逐步展示解析后的参数和结果，也可在保留已有前序结果的情况下重跑某一步。流程保存在当前浏览器的本地存储中，支持 JSON 导入和导出。

浏览器通过 `POST /api/workflows/run-step` 逐步运行流程。服务会先解析输入与前序结果引用，再将真实工具调用转发给当前 MCP 服务器。

## 开发检查

```sh
npm run typecheck
npm run test:tool-recipes
node --import tsx tests/tool-recipes-store-smoke.mjs
node scripts/smoke-tool-recipes.mjs
npm run test:tool-catalog
npm run smoke:tool-catalog
npm run test:workflow
npm run test:playground
npm run test:protocol
npm run test:resource-packs-exports
npm run smoke:resource-packs
npm run smoke:resource-reader
npm run test:openapi
npm run build
```

浏览器 Smoke 检查需要 Playwright Chromium。可使用以下命令安装：

```sh
PLAYWRIGHT_BROWSERS_PATH=.cache/playwright npx playwright install chromium
```
