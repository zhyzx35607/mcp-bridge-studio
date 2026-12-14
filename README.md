# MCP Bridge Studio 使用指南

MCP Bridge Studio 是用于本地开发和试用 MCP 服务器的工作台。它可以连接 stdio 与 Streamable HTTP 服务器，让用户在浏览器中浏览工具和资源、填写参数并查看真实调用结果，也可以将本地 stdio 服务器桥接为 MCP HTTP 服务。

## 快速开始

需要 Node.js 22 或更新版本。在仓库根目录安装依赖并启动工作台：

```sh
npm ci
npm run dev
```

浏览器打开 <http://127.0.0.1:3000>，即可开始体验。

### 首次使用路径

按下面的步骤可以完成从安装到第一次工具调用：

1. **安装依赖**：确认 Node.js 版本为 22 或更新版本，在仓库根目录运行 `npm ci`。
2. **启动工作台**：运行 `npm run dev`，然后打开 <http://127.0.0.1:3000>。
3. **连接 MCP 服务器**：在连接面板填写服务器的 stdio 命令和参数，或填写 Streamable HTTP 地址。也可以使用本地问候示例服务器，具体配置见[连接示例服务器](#连接示例服务器)。
4. **搜索工具**：连接成功后打开“工具目录”，在搜索框输入工具名称、描述、输入字段名或标签，也可以按服务器筛选并收藏常用工具。
5. **查看并填写参数**：点击工具查看 MCP `inputSchema`。详情会列出必填项、类型、说明、默认值和示例值；包含数组、对象或嵌套字段时，表单会展开对应层级。填写完成后点击“运行工具”即可查看真实返回结果。

下面的命令可快速启动工作台或仓库自带的一键示例：

| 用途 | 命令 | 打开地址 |
| --- | --- | --- |
| 启动基础工作台（需在页面连接服务器） | `npm run playground:demo` | <http://127.0.0.1:3000> |
| 运行资源浏览器示例 | `npm run resource-browser:demo` | <http://127.0.0.1:3000/resource-browser/> |
| 启动文件系统 HTTP 桥接示例 | `npm run dev -- --demo examples/sample-files` | <http://127.0.0.1:3000/mcp> |

`resource-browser:demo` 会自动连接本地资源示例服务器，可直接搜索资源、填写资源模板参数并读取内容。文件系统桥接示例会将 `examples/sample-files` 目录通过 MCP HTTP 端点提供给客户端。

### 调用问候工具

在工具调试页连接随附的问候示例服务器：

| 字段 | 值 |
| --- | --- |
| 名称 | 问候示例 |
| 命令 | `node` |
| 参数 | `examples/connection-playground-server.mjs` |
| 工作目录 | 仓库根目录 |

连接后选择 `greet`，只需填写必填参数 `name` 为 `Ada`，即可看到 `Hello, Ada.`。`tone` 和 `excited` 是可选参数。

### 通过 Streamable HTTP 真实调用示例工具

保持上面的 Studio（`npm run dev`）运行，在另一个终端从仓库根目录启动 HTTP 示例服务器：

```sh
node examples/live-tool-runner-server.mjs
```

服务器默认监听 `127.0.0.1:7333`，MCP 端点为 `http://127.0.0.1:7333/mcp`。在浏览器的连接面板中新建连接，选择“HTTP 流式传输”，填写连接名称（例如 `Live Tool Runner 示例`）和上述地址，然后点击“连接服务器”。连接成功后，工具目录会列出 `echo` 和 `intentional_error`。

选择 `echo`，为必填参数 `text` 填入 `你好，MCP！` 并点击“运行工具”；结果应回显相同文本，结构化结果中的 `echoed` 字段也应为 `你好，MCP！`。还可以运行 `intentional_error`，确认工作台会显示示例服务器返回的 MCP 工具错误。

也可以从仓库根目录运行自动化真实调用检查：

```sh
node scripts/smoke_live_tool_runner.js
```

该冒烟脚本会验证本地 Streamable HTTP 示例服务器的工具发现与调用结果，无需手动在页面中填写参数。

### 串联两个工具

连接下面的示例服务器，然后在工作区打开“工具流程”，新建流程并按顺序添加两个工具。第二步的 `notes` 参数引用第一步的实际结果：

| 字段 | 值 |
| --- | --- |
| 名称 | 工具流程示例 |
| 命令 | `node` |
| 参数 | `examples/tool-recipes/server.mjs` |
| 工作目录 | 仓库根目录 |

| 步骤 ID | 工具 | 参数 |
| --- | --- | --- |
| `read-notes` | `read_notes_directory` | `directory`：`examples/tool-recipes/notes` |
| `write-index` | `write_markdown_index` | `outputPath`：`.tmp/notes-index.md`；`notes`：`{ "$step": "read-notes", "path": "structuredContent.notes" }` |

保存并运行后，索引会写入 `.tmp/notes-index.md`。`npm run smoke:tool-workflows` 验证两步真实 MCP 调用及结果传递；`npm run smoke:tool-chains` 覆盖“工具流程”的浏览器端到端流程。更多说明见[工具流程](#创建保存和运行工具流程)。

## 功能亮点

- **工具目录与参数表单**：搜索、筛选和收藏 MCP 工具。收藏保存在应用工作区，首页可直接打开收藏工具；工作台依据输入 schema 生成中文表单，支持字符串、数字、布尔值、枚举、数组和嵌套对象，填写后即可通过对应连接调用工具。
- **工具清单升级对照**：升级 MCP 服务前保存当前连接的工具清单快照，重新连接升级后的服务后即可对照工具增删、参数增删，以及参数类型和必填状态变化。此功能只读取 MCP 工具清单，不会执行工具。
- **工具参数预设**：将工具表单当前参数保存为命名预设，之后可一键填入并继续调整。预设按服务器和工具分别保存，支持重命名、删除，也能从调用历史快速另存参数。
- **工具调用模板**：保存连接、工具和常用参数，使用 `{{变量名}}` 标出每次执行需要更改的值。模板页显示连接、工具、参数预览和最近结果，填写变量后即可再次调用；支持编辑、复制和删除。
- **MCP 工具调用历史**：保存真实调用的服务器、工具、完整参数、结果或错误及执行时间。独立的“调用记录”页面可按服务器、工具和关键词筛选，查看匹配记录的时间、参数摘要与结果摘要，并将原参数载入工具表单；检查或修改后由用户点击“运行工具”确认再次执行。
- **Python 与 TypeScript 代码示例**：工具调用成功后，结果详情会按本次工具名称、参数和当前连接配置生成两种语言的 MCP SDK 示例，支持切换语言并一键复制到项目中继续使用。示例自动隐藏连接密钥和疑似敏感参数，并用占位符提示需要自行填写的值。
- **HTTP 请求示例**：完成工具调用后，可从结果详情生成中文调用说明和 curl 命令。命令依据本次工具名、实际参数及 Streamable HTTP 连接生成，可复制到终端复现请求。
- **结果工作台**：在真实工具调用结果中固定重要结果，集中查看工具名称、调用时间和结果摘要；固定内容跨页面切换和应用重启保留，可打开完整结果或重新运行原调用。
- **常用连接**：将 stdio 或 Streamable HTTP 连接保存为命名条目。应用重启后可以重新连接，并继续查看工具、资源与提示词。连接支持重命名和删除，列表会显示连接状态。
- **导入 MCP 客户端配置**：在网页连接面板导入 MCP 客户端 JSON，检查识别出的服务器条目后加入常用连接，免去逐项填写连接信息。
- **工具媒体结果**：识别 MCP 标准 `image` 与 `audio` 内容块，并按返回顺序和文字一起展示。图片可放大预览，音频可在浏览器支持时播放；每个媒体块都会显示 MIME 类型和文件大小，并可下载原始文件。编码正文不会铺满默认结果页，完整内容仍可从“原始结果”查看。
- **工具结果表格**：工具返回订单、文件或搜索结果等对象数组时，可在结果详情切换到表格视图，从结构化结果或可解析的 JSON 中选择数组，筛选和排序行、选择显示列，并下载当前筛选结果的 CSV。复杂嵌套值可展开检查，原始结果仍可随时查看；表格只处理本次调用已有的数据，不会重新运行工具。
- **提示词模板**：通过 MCP `prompts/list` 浏览服务器模板，填写必填和选填参数后调用 `prompts/get`，按角色查看、复制消息或下载完整对话 Markdown。
- **工具流程**：将同一已连接服务器上的多个真实工具调用编成有序流程，可编辑参数、引用前序步骤的实际结果、保存并再次运行。运行记录展示每步状态、实际输入、输出和原始错误，失败后可从失败步骤继续。
- **MCP 操作配方**：从工具调用结果记录步骤，命名保存后可在工作台编辑参数、重新运行或重跑某一步。运行记录会展示每步实际发送的参数、返回结果和失败状态；每步发送前都可检查参数并确认。
- **资源浏览**：按已连接服务器搜索资源名称、说明和地址，直接阅读文本与 JSON，填写参数打开资源模板，并复制或下载原始内容。
- **阅读包**：将文本资源整理成可预览、可导出的阅读包。
- **其他开发工具**：导入 OpenAPI 描述生成 MCP 工具，并通过命令行读取 MCP 资源。

## 安装与启动

需要 Node.js 22 或更新版本。在仓库根目录安装依赖并启动：

```sh
npm ci
npm run dev
```

在浏览器打开 <http://127.0.0.1:3000>，即可使用工作台并连接 MCP 服务器。默认端口为 3000，也可以通过 `PORT` 环境变量修改。若要一键运行资源浏览器及其本地示例服务器，可使用 `npm run resource-browser:demo`，再打开 <http://127.0.0.1:3000/resource-browser/>。

自行连接其他 MCP 服务器时，可运行 `npm run dev`，打开 <http://127.0.0.1:3000> 后在工具调试页填写连接信息。

### 连接示例服务器

打开工具调试页，使用以下信息连接随附的问候示例服务器：

| 字段 | 值 |
| --- | --- |
| 名称 | 问候示例 |
| 命令 | `node` |
| 参数 | `examples/connection-playground-server.mjs` |
| 工作目录 | 仓库根目录 |

在“常用连接”中保存连接后，选择 `greet` 工具，填写必填的姓名即可查看真实调用结果、JSON-RPC 请求和执行耗时；语气与感叹号选项可以按需调整。该服务器也提供可读取的欢迎资源。

### 保存并重新打开常用连接

在连接面板填写连接名称和服务器参数，选择“保存连接”即可将配置加入常用连接列表。列表会显示每个条目的连接状态；点击“打开工具”会使用已保存的参数启动服务器，并直接发现其工具、资源和提示词。连接成功后可立即从工具列表选择并调用工具。应用重启后，保存的条目仍在列表中，点击“打开工具”即可重新连接，无需填写参数。列表也支持重命名和删除条目。

可以在列表中重命名连接以便区分用途，也可以删除不再需要的条目。若连接显示失败，请确认本地命令存在、参数和工作目录正确，或确认 HTTP 地址可访问，再点击“打开工具”重试。stdio 示例的工作目录应设为仓库根目录，确保相对参数路径 `examples/connection-playground-server.mjs` 能被找到。

连接条目及其命令参数或 HTTP 地址以 JSON 保存在启动应用时的工作目录下 `.tmp/connection-playground-profiles.json`，与连接表单共用存储。stdio 条目结构如下，`id` 由应用生成，`cwd` 应是仓库根目录的绝对路径：

```json
{
  "profiles": [
    {
      "id": "由应用生成",
      "name": "问候示例",
      "transport": "stdio",
      "command": "node",
      "args": ["examples/connection-playground-server.mjs"],
      "cwd": "/你的仓库绝对路径"
    }
  ],
  "lastProfileId": "由应用生成"
}
```

Streamable HTTP 条目使用 `transport: "http"` 和 `url` 字段，例如 `{ "id": "由应用生成", "name": "本地 HTTP 示例", "transport": "http", "url": "http://127.0.0.1:7331/mcp" }`。首次创建配置文件时仅允许当前用户读写。请勿将连接配置提交到版本库；`.tmp/` 属于本地运行数据。

`npm run smoke:connections` 会连接本地 MCP 示例服务器，验证保存连接、重启应用、重新连接和打开工具列表的流程。`npm run smoke:tool-catalog` 会实际连接两个本地示例服务器，验证工具浏览、调用和从工具目录打开工具的流程。

### 导入 MCP 客户端 JSON 配置

启动 Studio 并打开网页连接面板，进入 MCP 配置导入入口，粘贴客户端 JSON 配置。检查识别出的服务器条目后导入；条目会加入“常用连接”，之后可像手动保存的连接一样打开和管理。

例如，常见的 `mcpServers` 配置可以这样写：

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/folder"]
    }
  }
}
```

导入器识别 `mcpServers` 和 VS Code 的 `servers` 配置段，支持 stdio 的 `command`、`args`、`cwd` 和 `env`，以及 HTTP 的 `url` 和请求 `headers`；客户端其他设置不会迁移。导入时会保存 `env` 和 `headers`，但连接列表、配置列表及连接状态等公开 API 响应会隐藏这些敏感字段；更新已有配置时省略密钥字段会保留已保存的值。HTTP 地址中的内嵌用户名和密码会被拒绝。stdio 命令须能在运行 Studio 的本机执行；导入后请检查命令、参数、路径和服务地址是否适用于当前机器。CLI 暂不提供 MCP 客户端配置导入命令，请使用网页入口。

## 浏览服务器文档与资源

在工具调试页连接 MCP 服务器后，点击工作区顶部的“资源浏览”。页面按已连接服务器展示资源名称、说明和 URI，也会列出服务器公开的参数化资源模板。输入关键词可搜索名称、说明或地址，选择普通资源即可通过当前 MCP 连接读取内容。选择资源模板后，填写参数并点击“打开资源”，工作台会展开实际 URI 并调用 `resources/read`。点击“刷新列表”可重新发现服务器提供的资源。

文本、Markdown 和 JSON 可直接阅读，点击“复制内容”可复制文本，点击“下载原始文件”可保存内容。其他格式会显示无法预览的提示，并提供原始文件下载。再次打开同一资源或点击“重新读取”会重新向服务器读取内容。

安装依赖后，一条命令即可运行完整示例。

```sh
npm run resource-browser:demo
```

打开 <http://127.0.0.1:3000/resource-browser/>，可尝试以下资源。

| 资源地址 | 内容与操作 |
| --- | --- |
| `docs://resource-browser/guide` | 阅读保存在 `examples/resource-browser/docs/入门指南.md` 中的文档 |
| `docs://resource-browser/status` | 阅读、复制或下载 JSON |
| `docs://resource-browser/people/{name}` | 在参数表单填写 `name`，打开对应人物的 JSON 资料 |
| `docs://resource-browser/archive.bin` | 查看不支持预览的说明并下载原始文件 |

保持示例运行，修改并保存 `examples/resource-browser/docs/入门指南.md`，再选择指南资源或点击“重新读取”，即可看到服务器重新读取的最新内容。示例服务器还提供 `read_guide` 工具，可在“工具目录”中运行并查看同一份文档。资源示例单独放在 `examples/resource-browser/`。

```sh
npm run smoke:resource-browser
```

该浏览器冒烟检查会启动工作台与真实示例服务器，验证连接、搜索、资源读取、参数表单、复制下载和文档修改后重新读取，并回归工具目录调用。

## 浏览 MCP 提示词模板

连接 MCP 服务器后，打开左侧“提示词”目录即可查看服务器通过 `prompts/list` 发布的模板说明和参数。选择模板并填写必填参数，选填参数可以留空，再点击“获取提示词内容”。工作台会通过当前 MCP 连接调用 `prompts/get`，按服务器返回的顺序展示每条消息和角色。可以单独复制消息，也可以下载包含完整角色与消息顺序的 Markdown 对话。服务器返回的图片、音频和资源链接会按对应类型显示，资源链接可交给现有资源阅读器打开。

仓库附带使用官方 MCP SDK 编写的提示词示例服务器，包含两个带参数的实用模板和一个资源链接示例：

| 模板 | 参数 |
| --- | --- |
| `meeting_follow_up` | 必填：`recipient`、`meeting_notes`；选填：`tone` |
| `project_update` | 必填：`project_name`、`audience`、`progress`；选填：`blockers` |
| `reference_note` | 无参数，返回会后邮件撰写参考资料的资源链接 |

启动 Studio：

```sh
npm ci
npm run dev
```

打开 <http://127.0.0.1:3000>，在连接面板点击“试用提示词示例”，将工作目录设为仓库根目录后连接。Studio 会启动 `node examples/prompt-workbench/server.mjs` 作为独立 MCP 服务器进程，并通过 stdio 建立真实协议连接。连接后在左侧选择“提示词”，填写模板参数并生成对话。每条消息旁可复制该角色内容，结果区可下载完整 Markdown 文件。

```sh
npm run smoke:prompt-templates
```

此检查会启动应用和示例服务器，用真实浏览器连接并调用 `prompts/list`、`prompts/get`，验证填写参数、展示角色、复制与下载对话，以及打开资源阅读器的流程。浏览器操作记录写入 `.tmp/prompt-workbench-browser-smoke.json`。

## 预览和下载工具返回的图片与音频

单次工具调用结果会按 MCP 返回顺序展示文字和标准 `image`、`audio` 内容块。图片以预览图显示，点击可放大查看；浏览器支持的音频格式可直接播放。每个媒体块都会显示 MIME 类型和文件大小，并提供原始文件下载。浏览器无法播放的格式仍可下载。默认结果视图不会展开 Base64 数据；需要检查完整协议内容时，可打开结果区域的“原始结果”。

### 本地媒体演示

在仓库根目录启动 Studio：

```sh
npm ci
npm run dev
```

浏览器打开 <http://127.0.0.1:3000>，进入工具调试页并连接随附的本地 stdio 示例服务器。连接表单填写以下信息：

| 字段 | 值 |
| --- | --- |
| 名称 | 工具媒体结果示例 |
| 命令 | `node` |
| 参数 | `examples/tool_media_results/server.mjs` |
| 工作目录 | 仓库根目录 |

连接后运行 `show_media_gallery`，可通过真实 MCP 调用查看文字、原创 PNG 图片、另一段文字和合成 WAV 音频。工具的可选参数 `caption` 用于修改图片与音频之间的说明文字。点击图片可放大查看，使用媒体块旁的下载入口可保存原始文件。运行 `get_text_note` 可检查纯文字结果；运行 `get_unsupported_audio` 可确认浏览器不支持播放的 CAF 音频仍可下载。需要查看原始编码数据时，打开结果区域的“原始结果”。

示例服务器、媒体源文件和工具说明位于 `examples/tool_media_results/`。媒体结果冒烟检查分两步运行：先通过 stdio 直接调用示例服务器，核对工具列表、混合内容顺序和 MIME 类型，并确认返回的媒体字节与源文件逐字节一致；再启动工作台和无头 Chromium，验证工具调试页与工具目录中的媒体呈现、图片放大预览、音频播放和下载，以及纯文字结果和浏览器不支持直接播放的 CAF 音频下载。

```sh
npm run smoke:tool-media-results
```

排查失败阶段时，可分别运行对应检查：`node scripts/smoke-tool-media-results.mjs` 只检查 stdio 服务及其返回数据；`node tests/tool-media-results-browser-smoke.mjs` 运行浏览器端到端检查，要求安装与 Playwright 版本匹配的 Chromium。安装和运行浏览器冒烟检查的说明见下文“Chromium 浏览器冒烟检查”。

## 创建、保存和运行工具流程

启动应用并连接提供所需工具的 MCP 服务器后，打开工作区中的“工具流程”，点击“新建”，选择服务器，再添加至少两个步骤并编辑参数。使用步骤卡上的上移、下移按钮设置执行顺序。也可以在“工具目录”中点击工具旁的“加入工具流程”按钮，从真实工具调用入口开始编排，再继续添加同一服务器上的其他工具。

要将前序调用结果传给后续工具，选择目标步骤，在“插入结果字段”中填写目标参数名、来源步骤和结果路径，例如 `structuredContent.notes`，再插入引用。引用以 JSON 保存，格式为 `{ "$step": "步骤 ID", "path": "结果字段路径" }`。不填写 `path` 时会传递该步骤的完整 MCP 返回结果。

填写流程名称后点击“保存”。已保存的流程保存在工作台数据目录中，重新启动应用后仍可从流程列表打开、编辑或重命名。点击“运行流程”会按顺序调用所选服务器上的真实 MCP 工具，并保存最近一次运行记录。运行结果逐步显示状态、实际发送的参数和 MCP 返回内容；失败步骤会展示服务器返回的原始错误。修正失败步骤的参数后，可以从该步骤继续运行，之前成功步骤的结果仍可供后续步骤引用。

可以使用仓库自带的本地 MCP 服务器试跑两步流程。先按“保存并重新打开常用连接”一节连接示例服务器，将命令设为 `node`、参数设为 `examples/tool-recipes/server.mjs`，工作目录设为仓库根目录。然后在工具流程中添加以下步骤：

| 步骤 ID | 工具 | 参数 |
| --- | --- | --- |
| `read-notes` | `read_notes_directory` | `directory`：`examples/tool-recipes/notes` |
| `write-index` | `write_markdown_index` | `outputPath`：`.tmp/notes-index.md`；`notes`：`{ "$step": "read-notes", "path": "structuredContent.notes" }` |

保存并运行流程后，第一步会读取示例 Markdown 笔记，第二步会将第一步 `structuredContent.notes` 中的实际数据传给 `write_markdown_index`，并写入 `.tmp/notes-index.md`。可在运行记录中核对第二步收到的笔记内容以及工具返回的索引。端到端冒烟检查会连接本地示例服务器并验证连续两步真实调用：

```sh
npm run smoke:tool-workflows
```

## 创建、编辑和运行 MCP 操作配方

启动应用并连接 MCP 服务器后，在工具浏览页选择工具、填写参数并运行。调用结果出现后，使用结果页中的“记录步骤”入口把本次工具和参数加入配方；按顺序运行并记录后续工具调用。打开工作区“工具配方”，为配方命名并保存。保存的配方可从工作台列表重新打开，修改名称、说明、工具或参数后再次保存。

配方运行时会逐步显示每一步的执行状态、实际参数和 MCP 返回结果。调用失败时，结果会标出失败步骤和错误；修正输入后可从该步骤重跑，之前步骤的结果会继续作为后续步骤的输入。每次调用前，工作台都会展示待发送参数并等待确认。

仓库附带一个使用真实 MCP SDK 的本地服务器，提供读取示例笔记和写入 Markdown 索引两个工具。可以用它端到端试跑两步配方。先启动工作台：

```sh
npm ci
npm run dev
```

浏览器打开 <http://127.0.0.1:3000>，在连接面板创建本地 stdio 连接，填写以下信息：

| 字段 | 值 |
| --- | --- |
| 名称 | 工具配方示例 |
| 命令 | `node` |
| 参数 | `examples/tool-recipes/server.mjs` |
| 工作目录 | 仓库根目录 |

连接后调用 `read_notes_directory`，参数 `directory` 填 `examples/tool-recipes/notes`；再调用 `write_markdown_index`，参数 `outputPath` 填 `.tmp/notes-index.md`。在配方编辑器中确认第二步的 `notes` 使用第一步结果字段 `structuredContent.notes`，然后命名并保存。之后可从工作区“工具配方”打开该配方，修改输入并运行；生成的索引写入 `.tmp/notes-index.md`。每个结果卡片会展示真实参数和返回内容。

以下端到端冒烟检查会启动工作台及示例 MCP 服务器，通过浏览器创建并重开配方，执行两个真实工具调用，并检查每步参数、结果和最终生成的 Markdown 文件：

```sh
node scripts/smoke-tool-recipes.mjs
```

## 工具目录

在工具调试页连接 MCP 服务器后，打开“工具目录”可搜索当前连接中的工具。目录支持按名称、描述、输入字段和标签筛选，也可将高频工具加入收藏。收藏会保存在应用工作区，刷新页面或重启应用后仍然保留。选择工具可查看输入定义、必填项和示例值；填写参数并运行后，结果详情会提供本次调用对应的 Python 与 TypeScript 示例及复制入口。也可将当前已发现的工具及参数结构导出为 Markdown 目录，供团队查阅和交接。示例使用本次调用的工具名称和参数，复制后可按项目需要继续修改。

### 预览并导出工具目录

按以下步骤连接本地示例服务并导出工具目录。需要 Node.js 22 或更新版本；在仓库根目录安装依赖并启动工作台：

```sh
npm ci
npm run dev
```

浏览器打开 <http://127.0.0.1:3000>，进入“工具调试”，按下表填写本地 MCP 服务器连接信息，然后点击“连接服务器”：

| 字段 | 值 |
| --- | --- |
| 名称 | 问候示例 |
| 命令 | `node` |
| 参数 | `examples/connection-playground-server.mjs` |
| 工作目录 | 仓库根目录 |

连接成功后打开“工具目录”，即可发现并预览 `greet` 工具的用途和输入参数说明。点击“导出 Markdown”会下载简体中文目录，按服务器和工具整理描述、参数名称、类型、必填状态及说明；如果连接了多个服务器，导出内容会汇总当前已连接服务器的工具。浏览器冒烟检查会启动真实应用并连接本地示例服务器，核对目录预览和导出的 Markdown 内容：

```sh
npm run smoke:tool-catalog
```

另有端到端冒烟脚本会通过真实工作台入口下载目录，并逐项对照示例服务实际发现的工具和参数。需要 Python 3、已安装的 Python `playwright` 包，以及 `PLAYWRIGHT_BROWSERS_PATH` 所指向的现成 Chromium：

```sh
python scripts/smoke_tool_catalog_export.py
```

### 对照 MCP 服务升级前后的工具变化

升级服务前，先在“常用连接”中选择当前服务器配置并连接。在“工具目录”的“升级前后工具对照”区域点击“保存当前快照”。快照会记录该连接返回的工具名称和输入 schema，并保存在应用工作目录的 `.tmp` 数据中。

完成服务升级后，使用同一个连接配置重新连接新版本。在同一区域选择升级前保存的快照并点击“查看差异”，即可查看新增和移除的工具，以及同名工具参数的新增、移除、类型变化和必填状态变化。每项变化会同时显示旧值与新值；比较只调用 MCP `tools/list` 读取工具清单，不会执行任何工具。

仓库提供两版可单独启动的 stdio MCP 示例服务，可用来完整体验升级前后的流程。第一版连接参数为 `examples/tool-catalog-diff/v1-server.mjs`，第二版改用 `examples/tool-catalog-diff/v2-server.mjs`，命令均为 `node`，工作目录均为仓库根目录。先连接第一版并保存快照，再切换到第二版并重新连接，选择刚才的快照查看差异。示例会展示工具新增和移除、参数变成必填，以及参数类型变化。

### 收藏常用工具并快速调用

在工具列表或“工具目录”打开工具详情后，点击“收藏”即可加入收藏列表；再次点击可取消收藏。在“工具目录”的筛选栏选择“收藏”，即可快速只查看已收藏工具。回到工具浏览首页后，也可在“常用工具”快捷区看到已收藏工具及其所属连接和连接状态。打开收藏工具时，可直接选择该工具已有的参数预设；所选参数会填入对应的真实调用表单，仍可在运行前修改。后续调用也会记入现有调用记录。若服务器暂不可用，收藏仍会保留；存在已保存的连接配置时，可点击“重新连接并打开”后继续调用。收藏按服务器和工具名称区分，保存在应用工作目录的 `.tmp/tool-favorites.json` 中，刷新页面和重启应用后仍会保留。

```sh
npm run smoke:tool-favorites
```

该浏览器冒烟检查会启动实际应用并连接仓库内的问候 MCP 示例服务器，验证添加与取消收藏、刷新后恢复、从首页收藏入口打开调用表单、执行真实工具调用，以及服务器断开时显示不可用状态。

### 按参数结构填写并调用工具

在“工具目录”选择工具后，工作台会根据 MCP 工具的 `inputSchema` 生成中文参数表单。字符串和数字使用输入框，布尔值使用勾选项，枚举使用下拉列表，数组和对象按项目及属性结构递归生成表单。必填项、说明、默认值和数字范围会根据 schema 显示。填写后点击“运行工具”，参数会通过当前 MCP 连接发送。页面会展示结构化内容、文本内容或错误详情，并保留原始返回值供检查。

如需复用上次调用，可从“调用记录”载入参数；点击“载入上次参数”会恢复最近一次输入，点击“清空参数”可重置表单。填写完成后，表单会按 schema 类型转换值，并经当前连接调用 MCP 工具。结果区展示结构化内容、文本和错误详情，也可展开原始结果。

表单直接生成控件的兼容范围如下：

| 输入 schema | 表单控件 | 提交值 |
| --- | --- | --- |
| `string` | 文本框 | 字符串 |
| `number`、`integer` | 数字框 | 数字或整数 |
| `boolean` | 勾选框 | 布尔值 |
| `enum` | 下拉选项 | schema 中对应的枚举值 |
| `array`（`items` 为常见类型） | 可添加或移除条目的表单 | 数组 |
| `object`（含 `properties`） | 按属性递归生成表单 | 嵌套对象 |

必填标记、字段说明、默认值以及数字的 `minimum` / `maximum` 会按工具 schema 显示。数组与对象可以嵌套组合。`$ref`、`oneOf`、`anyOf` 等引用或组合 schema，以及需要整体编辑的复杂值，会显示 JSON 输入框；请填写合法 JSON，数组需为 JSON 数组、对象需为 JSON 对象。兼容范围以服务器提供的 `inputSchema` 为准。

可用随附的问候示例完成一次真实调用。连接 `examples/connection-playground-server.mjs`，在“工具目录”选择 `greet`，填写姓名、语气和是否使用感叹号，然后查看服务器返回内容。参数表单与工具目录共用当前连接和工具调用链路。

也可以连接专门用于验证复杂参数的本地示例服务器：

| 字段 | 值 |
| --- | --- |
| 名称 | 工具表单示例 |
| 命令 | `node` |
| 参数 | `examples/tool-forms-server.mjs` |
| 工作目录 | 仓库根目录 |

在“工具目录”选择 `echo_schema`，填写文本、数量、开关、模式、标签数组和嵌套选项后运行。服务器会在结构化结果中原样返回收到的参数，可用来核对复杂值的序列化。

执行浏览器端到端冒烟检查可启动实际 Node 应用，连接本地 MCP 示例服务器，并用生成的表单提交参数、校验复杂参数和结果：

```sh
npm run smoke:tool-forms
```

### 保存和复用工具参数预设

打开“工具目录”中的工具表单，填写一组常用参数后点击“保存当前参数”，输入名称，例如“日报目录”或“生产项目”。预设会保存表单当前的完整参数，并按服务器和工具分别归属。同名预设只会与同一服务器上的同一工具冲突，其他工具或服务器可以使用相同名称。

以后打开同一工具的表单（也可以先从“收藏”入口打开工具），在“常用参数预设”列表中选择名称并点击“填入参数”。参数会填回现有表单，可继续调整后点击“运行工具”，调用仍通过当前 MCP 连接执行。选择列表中的预设后，可以点击“重命名”修改名称，或点击“删除”移除预设。

从“调用记录”中找到一条调用，点击“另存为预设”并输入名称，即可复用这次调用的完整参数；之后可在该服务器与工具的表单中应用。预设保存在应用工作目录下的 `.tmp/tool-form-presets.json`，页面重载和应用重启后仍可使用。

例如，连接工具配方示例服务器（命令为 `node`，参数为 `examples/tool-recipes/server.mjs`），在 `read_notes_directory` 表单中把 `directory` 设为 `examples/tool-recipes/notes` 并保存为“团队笔记”；再将目录改为 `examples/resource-packs/library`，保存为“阅读包样例”。以后从工具目录或收藏入口打开该工具，选择相应预设即可载入目录参数；需要临时换目录时可直接编辑表单，再运行工具。

```sh
npm run smoke:tool-form-presets
npm run test:tool-form-presets-store
```

浏览器冒烟检查会启动工作台并连接本地 MCP 示例服务器，填写包含多个字段的工具表单，保存并重命名预设，刷新页面后重新载入，修改参数并执行真实调用，再删除预设。持久化测试会并发创建两组参数，重新加载存储后检查参数、重命名和删除结果。调用历史中的“另存为预设”也可将某次调用的参数保存到同一预设列表。

### 保存和再次执行工具调用模板

在工作区顶部打开“调用模板”，选择当前连接和工具，填写参数并保存为工具调用模板。为模板命名后，可在参数中用 `{{变量名}}` 标出每次调用时需要填写的值；没有占位符的参数会沿用保存的值。例如，连接“连接示例服务器”一节中的 MCP 服务器并选择 `greet`，可将参数保存为：

```json
{
  "name": "{{person}}",
  "tone": "friendly",
  "excited": true
}
```

打开工作区顶部的“调用模板”页面，可以查看模板对应的 MCP 连接、工具、参数预览和最近一次执行结果。填写变量后即可执行；例如填写 `person=林`，即可通过模板再次调用 `greet`。实际调用会经过模板所关联的 MCP 连接，结果会显示在调用结果详情中，并记入“调用记录”。模板支持编辑、复制和删除，保存在应用工作目录的 `.tmp/tool-call-presets.json`，应用重启后仍可使用。模板只保存连接标识，不会复制连接配置中的凭据；模板参数或工具结果若包含敏感业务信息，仍会按原样保存并显示。

运行浏览器端到端冒烟检查会启动工作台并连接本地 MCP 示例服务器，保存调用模板、修改变量后执行，并检查结果与持久化：

```sh
npm run smoke:tool-call-presets
npm run test:tool-call-presets-store
```

## 搜索并重新执行历史工具调用

每次真实调用 MCP 工具后，工作台会保存服务器、工具名称、完整输入参数、返回结果或错误，以及调用时间和耗时。记录保存在工作区 `.tmp/tool-call-history.json`，应用重启后仍可查看。

点击工作区导航中的“调用记录”打开完整历史。在页面的筛选区选择服务器和工具，并输入关键词；关键词会匹配调用参数和返回结果。记录会展示调用时间、参数摘要和结果摘要，方便在历史很多时定位某一次调用。调整筛选条件即可缩小结果，无需重新连接服务器。

找到记录后，点击“带入参数再次执行”将当时的参数载入对应工具的现有调用表单。若对应工具尚未连接，工作台会先连接已保存的服务器配置以打开表单；载入参数本身不会发起工具调用。检查或修改参数后，点击表单中的“运行工具”才会经当前 MCP 连接执行。调用结果照常展示，并以新的时间和结果追加到调用历史。

也可以在“工具目录”打开某个工具后查看该工具的调用记录，并按关键词筛选。选择记录带入参数后，可在原表单中继续编辑，再主动运行。

可以用仓库附带的 `greet` 示例确认完整流程：按“连接示例服务器”一节连接 `examples/connection-playground-server.mjs`，在工具目录运行 `greet` 并填写 `name`、`tone` 和 `excited`；打开“调用记录”，筛选对应服务器和 `greet`，再用关键词查找姓名或结果内容。点击“带入参数再次执行”后，可将 `name` 改为另一个名字，最后点击“运行工具”执行并比较两次结果。真实浏览器冒烟检查会连接本地 MCP 示例服务器，先调用两个工具，再从独立历史页重新运行其中一条记录，并核对原参数、返回内容和新历史记录：

```sh
npm run smoke:tool-call-history
```

## 固定重要结果到工作台

完成一次工具调用后，可在结果详情点击“固定到工作台”。固定项会记录工具名称、调用时间和最多 240 个字符的结果摘要；在应用导航中打开“结果工作台”，即可集中查看已固定结果。切换工具、连接或页面后，固定项仍会保留。

在结果工作台中点击某项可查看完整的 MCP 返回结果，也可以直接重新运行这条调用。重新运行会使用原调用的服务器和参数，并通过现有调用历史记录新结果；不再需要的项目可点击“取消固定”。固定数据保存在应用工作目录的 `.tmp/result-pinboard.json`，应用重启后仍可使用。该工作台适合留存稍后要检查或继续使用的结果，完整调用仍可在“调用记录”中查找。

## 将工具结果切换为表格

工具调用完成后，在该次调用的结果详情中打开“表格”视图。表格直接使用这次返回的结构化结果和可解析的 JSON 文本，并查找其中的对象数组；如果结果包含多个数组，可在数组选择器中指定要查看的列表。表格与原始结果视图共用同一份返回数据。

表格按行展示数组对象，并依据数据生成列。可勾选显示列、点击列标题排序、输入关键词筛选行，也可展开查看复杂对象和数组。点击“下载 CSV”会导出当前筛选后的行、排序和显示列。切换视图、选择数组、筛选、排序、调整列和下载都在当前结果上完成，不会再次调用 MCP 工具。

手动试用时，在连接面板使用以下信息启动表格示例服务器：

| 字段 | 值 |
| --- | --- |
| 名称 | 结果表格示例 |
| 命令 | `node` |
| 参数 | `examples/tool_result_table/server.mjs` |
| 工作目录 | 仓库根目录 |

连接后选择 `list_orders` 并运行，在这次调用的结果详情中打开表格视图。该工具返回 `structuredContent.orders`，可用“杭州”筛选订单、按“金额”排序、隐藏“状态”列，再下载 CSV。`get_status` 返回普通文本，可用于确认普通结果仍显示原始详情。

运行数据测试可检查对象数组提取、格式化、列生成和 CSV 内容。浏览器端到端冒烟会启动工作台并连接随附的 MCP 示例服务器，真实调用 `list_orders`，从该次调用的结果详情切换到表格，再验证数组选择、关键词筛选、排序、隐藏列和 CSV 下载。冒烟会检查操作期间只发出一次工具调用请求，并解析下载文件中的行、列名和中文内容。

```sh
npm run test:tool-result-table-data
npm run smoke:tool-result-table
```

## 复制工具调用代码示例

工具调用成功后，结果详情会显示“可复用代码”区域。选择 Python 或 TypeScript 可切换示例，点击“复制示例”即可粘贴到项目中。示例包含本次调用的工具名称、参数结构、当前连接方式和 MCP SDK 安装提示，普通参数值与刚才实际发送的调用一致。参数名包含密码、令牌或密钥等关键词时，对应值会替换为 `<填写工具参数>`，请在运行前补上需要的值。

完整操作只需三步：

1. 在工具列表中选择已连接服务器的工具，填写参数并点击“运行工具”。
2. 在调用结果页的“可复用代码”区域切换 Python 或 TypeScript，检查工具名称、参数和连接说明。
3. 点击“复制示例”，将代码粘贴到自己的项目；先安装示例顶部提示的 MCP SDK，再补齐占位符参数。

stdio 示例会保留命令、参数和工作目录；Streamable HTTP 示例会保留脱敏后的地址和路径。两种示例都使用本次真实调用的参数结构，便于从验证过的调用直接开始开发。

可以用仓库中的问候工具试用：启动 `npm run dev`，在连接面板添加 stdio 连接，命令填 `node`，参数填 `examples/tool-recipes/greeting-server.mjs`，工作目录设为仓库根目录。连接后打开“工具目录”，调用 `compose_greeting`，例如填写 `name` 为 `Mira`、`style` 为 `warm`。在结果详情中切换两种语言并复制，示例中的工具名和参数会对应这次调用。

示例会沿用当前连接配置中的非敏感部分：stdio 命令、参数和工作目录，或 Streamable HTTP 地址、路径及非凭据查询参数。连接密钥不会写入示例；识别出的凭据查询参数会保留参数名，并将值替换为“填写连接凭据”占位值。若 HTTP 地址使用 Basic Auth，示例会移除 URL 中的用户名和密码，并提示通过 `MCP_AUTH_USERNAME` 与 `MCP_AUTH_PASSWORD` 环境变量填写。运行前请补齐凭据，并避免把密钥写入代码或提交到版本库。

运行浏览器冒烟检查可启动应用并连接真实的本地 MCP 示例服务器，调用 `compose_greeting`，核对两种语言示例中的工具参数、连接说明、复制结果与凭据脱敏：

```sh
npm run smoke:tool-snippet-export
```

## 复制 HTTP 请求示例

通过 Streamable HTTP 连接调用工具后，在结果详情底部点击“生成 HTTP 请求示例”。工作台会按本次调用的工具名称和实际参数生成中文说明，展示结果摘要，并提供可复制的 `curl` 请求。命令沿用当前 HTTP 地址，并先完成 MCP 初始化、再发送工具调用；stdio 连接没有 HTTP 地址，因此不会生成 curl 命令。

复制命令后，可先检查请求地址和参数，再粘贴到 Bash 终端运行，或保存为 `.sh` 文件后执行 `bash 文件名.sh`。地址中的用户名、密码以及看起来像凭据的查询参数会被隐藏并替换为占位提示，运行前需按服务要求补齐；服务若需要其他认证信息，也请在本地按服务配置添加。请求体使用本次调用的工具名和参数；中文说明中的结果摘要仅供核对，不会作为请求参数发送。

## MCP 工具批量运行

在“工具目录”中选择同一个 MCP 工具，点击“批量运行”即可粘贴 CSV/TSV 表格内容或导入 CSV/TSV 文件。首行填写列名，之后每行代表一次工具调用；界面会展示列映射、默认值和逐行预览。执行前会再次列出工具、目标服务器和行数。导入数据只会保存成待执行批次，确认后才会调用真实 MCP 工具。结果按行保存在 `.tmp/tool-batches.json`，可勾选失败行、修正参数后重跑，也可下载包含原始参数、状态、文本结果和错误信息的 CSV。

仓库附带真实 MCP SDK 编写的只读文件检索服务器。先启动 Studio，在工具调试页保存并连接以下服务器：

| 字段 | 值 |
| --- | --- |
| 名称 | 本地文件检索示例 |
| 命令 | `node` |
| 参数（第 1 行） | `examples/tool-batch/server.mjs` |
| 参数（第 2 行） | `examples/tool-batch/library` |
| 工作目录 | 仓库根目录 |

打开“工具目录”，选择 `read_file`，在批量运行表格中导入 `path` 列。示例文件位于 `examples/tool-batch/library/`。运行 `npm run smoke:tool-batch` 可通过浏览器连接真实本地 MCP 服务器，验证五行参数、失败行修正与单行重跑、结果 CSV 下载。

## 阅读包

连接 MCP 服务器后，在工作区中打开“阅读包”，添加文本或 Markdown 资源，即可预览内容、调整章节标题和顺序并将阅读包保存在本地。导出为独立 HTML 阅读器或 Markdown 文档包时，会包含目录，以及每篇文档对应的服务器和资源 URI。

示例笔记位于 `examples/resource-packs/library/`。连接 `examples/resource-packs/server.mjs` 可读取这些文件，也可以运行浏览器检查：

```sh
npm run smoke:resource-packs
```

## 资源阅读器与命令行

在工具调试页连接服务器并打开“资源阅读器”，即可浏览资源和资源模板。阅读器支持文本、Markdown、JSON 和常见图片，可查找文字、复制内容或 URI、下载原始内容，也会保留最近打开的资源链接。

命令行使用 Studio 最近保存的连接配置，配置文件为 `.tmp/connection-playground-profiles.json`。先启动 Studio 并连接服务器，再构建命令行程序：

```sh
npm run build
./bin/mcp-bridge resources list
./bin/mcp-bridge resources read 'example://resource-reader/people/Ada'
```

在命令末尾添加 `--json` 可输出 JSON。`resources list` 会根据服务器分页信息读取全部资源与模板。要连接随附示例，在连接表单中使用命令 `node`、参数 `examples/resource-reader/server.mjs` 和仓库根目录作为工作目录。连接后可读取 Markdown 指南，或使用“人物档案”模板获取 JSON。

```sh
node scripts/smoke-resource-reader.mjs
```

## 连接其他服务器与 HTTP 桥接

stdio 连接需要填写可执行命令；命令参数框中每行填写一个参数，并可设置工作目录。Streamable HTTP 连接需要填写服务地址。连接配置可以保存在当前工作区，之后可从浏览器重新连接。

MCP Bridge Studio 还可以将单个 stdio 服务器通过 Streamable HTTP 暴露给 MCP 客户端。下面的文件系统示例只开放指定目录：

```sh
npm run dev -- --demo examples/sample-files
```

服务启动后，桥接端点为 <http://127.0.0.1:3000/mcp>。可在 `--demo` 后指定其他目录的绝对路径。

## 导入 OpenAPI 描述

先在一个终端启动 Pet Store 示例服务：

```sh
node examples/petstore-server.mjs
```

再在另一个终端启动 OpenAPI 桥接服务：

```sh
npm ci
npm run build
PATH="$PWD/bin:$PATH" mcp-bridge import-openapi examples/petstore.yaml --serve --port 7331
```

导入器接受本地 YAML 或 JSON 文件，也可读取 OpenAPI 文档 URL。随附 Pet Store 描述会生成 `list_pets`、`get_pet` 和 `create_pet` 工具，并包含查询、路径、请求头和 JSON 请求体参数。桥接端点为 <http://127.0.0.1:7331/mcp>。

也可以启动 `npm run dev` 并打开 OpenAPI 页面，选择本地文件或 URL，预览操作，再选择操作查看生成的输入并试调用 API。成功试调用后可启用 MCP 桥接。

## 开发检查

```sh
npm run typecheck
npm run test:tool-recipes
node --import tsx tests/tool-recipes-store-smoke.mjs
node scripts/smoke-tool-recipes.mjs
npm run test:tool-catalog
npm run smoke:tool-catalog
npm run smoke:tool-forms
npm run smoke:tool-call-history
npm run smoke:tool-media-results
npm run smoke:tool-chains
npm run smoke:tool-workflows
npm run test:workflow
npm run test:playground
npm run smoke:connections
npm run test:protocol
npm run test:resource-packs-exports
npm run smoke:resource-packs
npm run smoke:resource-reader
npm run smoke:resource-browser
npm run test:openapi
npm run build
```

### Chromium 浏览器冒烟检查

浏览器冒烟检查要求 Node.js 22、通过 `npm ci` 安装锁文件指定的 Playwright 版本，以及与该版本匹配的 Chromium。Linux 冷安装还需要 Chromium 系统库；请在安装和运行冒烟测试时使用同一个 `PLAYWRIGHT_BROWSERS_PATH`：

```sh
PLAYWRIGHT_BROWSERS_PATH="$PWD/.tmp/playwright" npm ci
PLAYWRIGHT_BROWSERS_PATH="$PWD/.tmp/playwright" npx playwright install --with-deps chromium
PLAYWRIGHT_BROWSERS_PATH="$PWD/.tmp/playwright" node --input-type=module -e 'import { chromium } from "playwright"; const browser = await chromium.launch({ headless: true }); await browser.close();'
PLAYWRIGHT_BROWSERS_PATH="$PWD/.tmp/playwright" npm run smoke:local-tool
```

`npm run smoke:local-tool` 复用 `tests/server-import-browser-smoke.mjs`：它会连接本地 MCP 示例、发现工具、填写 `name=Ada`、实际调用 `greet`，并断言页面展示真实结果 `Hello, Ada.`。CI 与本地冒烟共用 `.tmp/playwright`；该目录已忽略，不要将浏览器缓存或绝对路径提交到仓库。

故障排查时先看具体失败阶段，不要把所有 Chromium 错误都归为“安装失败”：

- 报缺少共享库或浏览器启动时报 `error while loading shared libraries`：Linux 系统依赖缺失；在 Linux 上重跑 `npx playwright install --with-deps chromium`。
- 报找不到浏览器可执行文件、缓存目录没有 Chromium：安装与运行使用了不同的 `PLAYWRIGHT_BROWSERS_PATH`；两条命令都设为 `$PWD/.tmp/playwright` 后重新安装并运行。
- 浏览器版本不匹配：先运行 `npm ci`，再用锁文件解析出的 Playwright 版本执行 `npx playwright install chromium`，不要改用系统 Chromium。
- 下载器报网络、代理或 TLS 错误：这是浏览器下载环境问题；检查当前环境的代理、证书和到 Playwright 下载源的访问后重试下载，不要通过跳过浏览器测试掩盖失败。

历史根因：PR #14 曾提交指向开发机缓存的 `.cache/playwright` 机器专属符号链接，以及指向另一工作区 `node_modules` 的部分下载链接，缓存不能在干净 runner 上复用；现在忽略完整及部分缓存，只在 runner 上冷安装。最新失败运行 #127（run `49171257404`，提交 `411e80f`）则在任何步骤开始前被 GitHub 拒绝：job 级 `env` 使用了该作用域不可用的 `${{ runner.temp }}`，因此没有发生系统依赖安装、浏览器下载或测试执行；现改用可用的 `${{ github.workspace }}`。此外，工具目录浏览器冒烟中的复制按钮局部变量改名为 `copyButton`，保留原有剪贴板和所有既有断言。
