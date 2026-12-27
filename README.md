# MCP Bridge Studio

MCP Bridge Studio 是一个用于连接、浏览和调用 MCP（Model Context Protocol）服务器的本地网页工作台。它可以连接本地 stdio 服务器和 Streamable HTTP 服务器，读取工具的 `inputSchema`，填写参数并查看真实结果，也可以浏览资源和提示词。

工作台还提供连接配置导入导出、参数预设、调用记录、结果导出、文件系统桥接和 OpenAPI 导入。所有示例都使用仓库中随附的本地服务，不需要模型 API 密钥。

## 安装依赖

需要 Node.js 22 或更高版本。请从项目根目录执行以下命令。

```sh
npm ci
```

开发时可直接运行 TypeScript 源码。需要构建产物时再执行以下命令。

```sh
npm run build
```

## 启动工作台

安装依赖后选择一个入口。默认地址是 `http://127.0.0.1:3000`。

| 用途 | 命令 | 地址 |
| --- | --- | --- |
| 通用工作台 | `npm run playground:demo` | `http://127.0.0.1:3000` |
| 资源浏览示例 | `npm run resource-browser:demo` | `http://127.0.0.1:3000/resource-browser/` |
| 将示例目录桥接为 MCP 服务 | `npm run dev -- --demo examples/sample-files` | `http://127.0.0.1:3000/mcp` |
| 运行构建后的应用 | `npm run build && npm start` | `http://127.0.0.1:3000` |

日常开发也可以运行 `npm run dev`。可以用环境变量或参数调整监听地址。

```sh
HOST=127.0.0.1 PORT=3001 npm run dev
npm run dev -- --port 3001
```

运行 `npm run dev -- --help` 可查看所有工作台参数。

## 第一次连接并调用工具

### 本地 stdio 服务器

1. 在一个终端启动工作台。

   ```sh
   npm run playground:demo
   ```

2. 打开 `http://127.0.0.1:3000`，在连接面板添加连接。
3. 填写以下配置。

   | 字段 | 值 |
   | --- | --- |
   | 传输方式 | 本地命令（stdio） |
   | 启动命令 | `node` |
   | 启动参数 | `examples/connection-playground-server.mjs` |
   | 工作目录 | 项目根目录 |

   工作目录可以填写当前项目的绝对路径。先在项目根目录运行 `pwd`，再将输出粘贴到该字段即可。

4. 点击“保存连接”，再点击“连接服务器”。连接成功后，工具目录会出现 `greet`。
5. 选择 `greet`，填写必填参数 `name`，例如 `Ada`，然后点击“运行工具”。等价的参数 JSON 如下。

   ```json
   {
     "name": "Ada"
   }
   ```

   返回文本应为 `Hello, Ada.`。`tone` 可选 `friendly` 或 `professional`，`excited` 可设为 `true` 以使用感叹号。示例服务器也公开了资源 `example://playground/welcome`。

### Streamable HTTP 服务器

保持工作台运行，在另一个终端启动 HTTP 示例服务器。

```sh
node examples/live-tool-runner-server.mjs
```

在连接面板选择 HTTP 流式传输，填写地址 `http://127.0.0.1:7333/mcp`，然后连接。工具目录会发现 `echo` 和 `intentional_error`。

调用 `echo` 时填写以下参数。

```json
{
  "text": "你好，MCP！"
}
```

结果会回显文本，结构化结果的 `echoed` 字段也会包含相同内容。`intentional_error` 是用于演示错误处理的工具。它会返回 `isError: true`，这表示服务器已经响应并返回了工具结果，和连接失败不同。

## 发现和运行工具

1. 在连接面板保存一个 stdio 或 HTTP 连接并建立会话。
2. 打开工具目录。连接成功后点击“发现工具”，服务器公开的工具、资源和提示词会被读取。服务器更新定义后使用刷新按钮重新读取。
3. 使用搜索框按工具名称、描述、输入字段或服务器名称查找工具，也可以按标签、收藏和最近使用情况筛选。
4. 选择工具后查看 `inputSchema`。表单会显示字段类型、必填状态、说明、默认值和示例。
5. “复制 JSON 模板”只复制根据 Schema 生成的参数模板，不会执行工具。工具详情中的 Python、TypeScript 或 Node.js 示例也可以复制到自己的客户端中。
6. 填写参数并明确点击“运行工具”。结果区域会显示文本、结构化数据和媒体内容。需要再次尝试时修改参数后重新运行即可。

参数预设、调用记录和结果固定功能可以在工作区中复用之前的输入和结果。工具目录还支持导出 Markdown 清单，跨服务器比较工具 Schema，以及将调用结果导出为 Markdown。

## 连接失败和工具错误的恢复

先区分错误类型，再决定恢复动作。

| 现象 | 含义 | 处理方式 |
| --- | --- | --- |
| 连接状态为“连接失败”，没有工具列表 | stdio 命令或 HTTP 传输没有建立会话 | 查看连接卡片的“最近失败”，修正命令、参数、工作目录或 HTTP 端点，再点击“重新连接” |
| 连接成功但工具列表为空 | 服务没有公开工具，或目录尚未刷新 | 确认服务器实现了工具能力，点击“发现工具”或刷新目录 |
| 工具结果带有 `isError: true` | MCP 服务器已经收到请求并报告工具执行失败 | 查看错误文本，修正参数或服务器逻辑，然后在工具表单再次点击“运行工具” |
| 调用时出现传输错误 | 会话在调用期间断开，未取得有效的工具结果 | 检查服务器进程和端口，确认 HTTP 地址仍可访问，重新连接后重试 |

常见排查顺序如下。

1. stdio 连接检查 `node` 或其他启动命令是否可执行，参数是否按行填写，脚本路径是否正确，工作目录是否存在。
2. HTTP 连接检查示例服务器是否仍在运行，端口是否被占用，地址是否包含正确的 `/mcp` 路径。
3. 在连接卡片查看最近失败原因和最近尝试时间。修正配置后点击“重新连接”，不要删除原连接，这样可以继续使用已保存的配置。
4. 连接恢复后刷新工具目录，再调用一个简单工具确认结果。

## 命令行调用工具

`tool:call` 使用标准 `mcpServers` 或 VS Code `servers` JSON 配置连接服务器、发现工具并执行一次调用。先构建项目，再调用随附的加法示例。

```sh
npm run build
npm run tool:call -- \
  --server examples/tool_call/server.json \
  --tool add \
  --args '{"a":2,"b":3}'
```

命令会输出文本结果 `5` 和结构化结果 `{"result":5}`。多服务器配置需要额外指定 `--server-name`。查看帮助可以运行以下命令。

```sh
npm run tool:call -- --help
```

资源命令使用工作台最近保存的连接。连接服务器后可以列出和读取资源。

```sh
npm run build
./bin/mcp-bridge resources list
./bin/mcp-bridge resources read 'example://playground/welcome'
```

追加 `--json` 可以输出 JSON。

## 资源、提示词和阅读包

运行资源浏览示例可以直接查看文本、JSON 和资源模板。

```sh
npm run resource-browser:demo
```

示例资源包括以下 URI。

- `docs://resource-browser/guide`
- `docs://resource-browser/status`
- `docs://resource-browser/people/{name}`
- `docs://resource-browser/archive.bin`

连接其他 MCP 服务器后，可以在工作台的“资源”目录读取资源，在“提示词”目录填写模板参数并生成消息。文本资源还可以加入“阅读包”，整理顺序和标题后导出 Markdown 或离线 HTML。

资源读取失败时回到连接管理页，检查服务器状态和最近失败原因，重新连接后刷新资源列表。资源模板和提示词模板调用失败时，检查所有必填参数，再点击“打开资源”或“生成对话”。

## 文件系统和 OpenAPI 桥接

文件系统示例把一个本地目录通过 `/mcp` 暴露为 MCP 服务。目录参数可以替换为需要共享的目录。

```sh
npm run dev -- --demo examples/sample-files
```

导入 OpenAPI 描述并启动 MCP 端点时，先在一个终端启动随附的 Petstore HTTP 示例。

```sh
node examples/petstore-server.mjs
```

再在另一个终端运行桥接器。

```sh
npm run build
./bin/mcp-bridge import-openapi examples/petstore.yaml --serve --port 7331
```

MCP 客户端可以连接 `http://127.0.0.1:7331/mcp`。OpenAPI 描述也可以替换为本地 JSON、YAML 文件或可访问的 URL。

## 导入和导出连接配置

在连接面板点击“导入 JSON”，选择或粘贴包含 `mcpServers` 或 `servers` 的配置。stdio 配置支持 `command`、`args`、`cwd` 和 `env`，HTTP 配置支持 `url` 和 `headers`。

以下配置可以在项目根目录启动工作台时使用。

```json
{
  "mcpServers": {
    "greeting": {
      "command": "node",
      "args": ["examples/connection-playground-server.mjs"],
      "cwd": "."
    }
  }
}
```

工作台的配置导出面板可以生成 `mcpServers` 或 `servers` 格式。导出后请在目标设备检查 `cwd`、脚本路径、环境变量和 HTTP 请求头。含有凭据的字段应在目标设备重新填写，不要把秘密提交到代码仓库或发送给不可信的客户端。

## 本地数据与可选验证

工作台会在启动目录保存连接配置、参数预设和调用记录。更换工作目录后会使用新目录中的数据。需要迁移时只复制确认过内容的配置文件，并检查其中是否含有本机路径或敏感字段。

安装依赖后可以运行以下基础检查。

```sh
npm run typecheck
npm run build
npm test
```

`npm test` 会执行项目的完整测试集合。浏览器相关检查需要本机可用的 Playwright 浏览器，具体功能入口以 `package.json` 中的脚本为准。

## CI 失败证据与验收记录

- 原始失败是 `CI` 工作流 Run `261`（Run ID `52041371314`），对应 `head_sha` `b7ac0a241c21eb95c3230ad035a29505bc9efe53`。`verify` Job（Job ID `160910653516`）第一个失败步骤是 `npm run smoke:tool-catalog`；其后的步骤均为 `skipped`，只是 `verify` 汇总失败的结果，不是独立根因。
- GitHub 日志接口返回 `403 Must have admin rights to Repository`，因此无法把远端日志中的 stdout/stderr 当作首个异常证据。未先执行 `npm ci` 时本地出现的 `ERR_MODULE_NOT_FOUND: playwright` 仅是环境前置问题，不是工具目录故障。
- 后续 Run `262`（Run ID `52045310088`）对应 `head_sha` `2a7e49f2246a228e4e25bfd24137ce0934098ef3`，`verify` Job ID 为 `160923389428`。首个有效异常来自 `npm run smoke:tool-catalog` 中 `tests/tool-catalog-browser-smoke.mjs:271`：断言期望 `/stdio/i`，实际读到 `正在生成连接说明…`（`AssertionError [ERR_ASSERTION]`）；这不是 `verify` 汇总本身的故障。该日志证据显示 SDK 预览先进入可见状态、异步 snippets 请求尚未完成，浏览器冒烟立即读取了 loading 占位文本。
- 目录故障的根因是断开服务器后，过期的异步 catalog 响应仍可能覆盖刷新后的状态并恢复旧工具。`public/tool-catalog.js` 现在使用刷新序列丢弃过期响应，避免 stale response 污染当前目录；`scripts/smoke_mcp_catalog_recovery.mjs` 会从正式入口回放发现、错误调用和恢复调用。
- 针对 Run `262`，SDK 预览现保持隐藏并标记 `aria-busy`，直到对应 snippets 响应成功写入；参数无效和请求失败时则显示错误态，不把 loading 占位误报为就绪内容。
- 验收时应先安装依赖和 Chromium，再按 `.github/workflows/ci.yml` 的 `verify` 步骤顺序执行；同时运行 `node scripts/smoke_mcp_catalog_recovery.mjs`，确认正式 `/api/tool-catalog` 分页发现、`intentional_error` 后带参 `echo` 恢复、真实结果和 snippets 均通过。

## 获取帮助

- 工作台参数：`npm run dev -- --help`
- 命令行工具：`npm run tool:call -- --help`
- CLI 总览：构建后运行 `./bin/mcp-bridge --help`
