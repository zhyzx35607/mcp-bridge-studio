# MCP Bridge Studio 使用指南

MCP Bridge Studio 是用于本地开发和试用 MCP 服务器的工作台。它可以连接 stdio 与 Streamable HTTP 服务器，让用户在浏览器中浏览工具和资源、填写参数并查看真实调用结果，也可以将本地 stdio 服务器桥接为 MCP HTTP 服务。

## 功能亮点

- **工具目录与参数表单**：搜索、筛选和收藏 MCP 工具。收藏保存在应用工作区，首页可直接打开收藏工具；工作台依据输入 schema 生成中文表单，支持字符串、数字、布尔值、枚举、数组和嵌套对象，填写后即可通过对应连接调用工具。
- **工具参数预设**：将工具表单当前参数保存为命名预设，之后可一键填入并继续调整。预设按服务器和工具分别保存，支持重命名、删除，也能从调用历史快速另存参数。
- **MCP 工具调用历史**：保存真实调用的服务器、工具、完整参数、结果或错误及执行时间。独立的“调用记录”页面可按服务器、工具和关键词筛选，查看匹配记录的时间、参数摘要与结果摘要，并将原参数载入工具表单；检查或修改后由用户点击“运行工具”确认再次执行。
- **结果工作台**：在真实工具调用结果中固定重要结果，集中查看工具名称、调用时间和结果摘要；固定内容跨页面切换和应用重启保留，可打开完整结果或重新运行原调用。
- **常用连接**：将 stdio 或 Streamable HTTP 连接保存为命名条目。应用重启后可以重新连接，并继续查看工具、资源与提示词。连接支持重命名和删除，列表会显示连接状态。
- **工具媒体结果**：工具返回图片或音频时，可按原顺序预览图片、播放音频、查看 MIME 类型和文件大小，并下载原始文件。混合结果也保留原始内容查看入口。
- **提示词模板**：通过 MCP `prompts/list` 浏览服务器模板，填写必填和选填参数后调用 `prompts/get`，按角色查看、复制消息或下载完整对话 Markdown。
- **工具链**：从已连接服务器的真实工具中编排 2–4 个调用步骤，可调整顺序、引用前序结果字段、命名保存并再次运行。运行记录展示每步的实际参数、结果和进度；失败后可从失败步骤重试。
- **MCP 操作配方**：从工具调用结果记录步骤，命名保存后可在工作台编辑参数、重新运行或重跑某一步。运行记录会展示每步实际发送的参数、返回结果和失败状态；每步发送前都可检查参数并确认。
- **资源浏览**：按已连接服务器搜索资源名称、说明和地址，直接阅读文本与 JSON，填写参数打开资源模板，并复制或下载原始内容。
- **阅读包**：将文本资源整理成可预览、可导出的阅读包。
- **其他开发工具**：组合多步工具工作流、导入 OpenAPI 描述生成 MCP 工具，并通过命令行读取 MCP 资源。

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

在“常用连接”中保存连接后，选择 `greet` 工具，填写姓名和语气即可查看真实调用结果、JSON-RPC 请求和执行耗时。该服务器也提供可读取的欢迎资源。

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

单次工具调用结果会依照 MCP 返回顺序展示文字、图片和音频。图片可直接预览，音频可在浏览器支持时播放。每个媒体块都会显示 MIME 类型和文件大小，并提供原始文件下载。浏览器不支持播放的音频格式仍可下载。需要检查完整协议内容时，可在结果区域打开“原始结果”。

先按上方的安装说明启动 Studio，在工具调试页连接随附的本地媒体示例服务器。连接表单使用以下信息：

| 字段 | 值 |
| --- | --- |
| 名称 | 工具媒体结果示例 |
| 命令 | `node` |
| 参数 | `examples/tool_media_results/server.mjs` |
| 工作目录 | 仓库根目录 |

在工具列表中选择 `show_media_gallery` 并运行，可通过真实 stdio MCP 通信查看按原始顺序返回的文字、原创 PNG 图片和合成 WAV 音频。点击图片可查看预览，使用媒体块旁的下载入口可保存原始文件。选择 `get_text_note` 可确认纯文字工具结果仍按文本显示。结果区域的“原始结果”入口会保留完整 MCP 返回内容，便于检查原始编码数据。

也可以在 `examples/tool_media_results/README.md` 查看示例工具和文件说明。运行浏览器端到端冒烟检查可启动实际 Node 应用与示例服务器，通过浏览器发起工具调用，并检查媒体预览、播放、下载和纯文本结果：

```sh
npm run smoke:tool-media-results
```

## 创建并运行多步工具流程

启动应用并连接提供所需工具的 MCP 服务器后，打开工作区中的“工具流程”。点击“新建”，选择流程使用的服务器，再添加 2–4 个步骤并从该服务器的工具列表中选择工具。每步填写 JSON 参数；用步骤卡上的上移、下移按钮调整执行顺序。

也可以在“工具目录”中点击已连接工具旁带“加入工具流程”提示的 `+` 按钮，将该工具加入草稿。返回工具目录后，可继续加入同一服务器上的其他工具；如果当前打开了已保存流程，加入工具会切换为新草稿，不会覆盖原流程。

要把前序调用结果传给后续工具，先点击目标步骤卡，在“插入结果字段”中填写目标参数名，选择前序步骤并填写结果路径，例如 `structuredContent.notes`，再点击“插入引用”。插入的 JSON 引用格式为 `{ "$step": "步骤 ID", "path": "结果字段路径" }`；省略 `path` 会传递该步骤的完整 MCP 返回结果。保存后，顶部的已保存流程列表可再次打开流程，也可重命名。运行页面会显示每步当前进度、真实发送的参数和 MCP 返回结果；失败时可修正失败步骤的参数并点击“重新运行此步骤”，此前成功步骤的结果会继续供后续步骤使用。

可以使用仓库自带的本地 MCP 服务器试跑两步链路。先按“保存并重新打开常用连接”一节连接示例服务器，将命令设为 `node`、参数设为 `examples/tool-recipes/server.mjs`，工作目录设为仓库根目录。然后在工具流程中添加以下步骤：

| 步骤 ID | 工具 | 参数 |
| --- | --- | --- |
| `read-notes` | `read_notes_directory` | `directory`：`examples/tool-recipes/notes` |
| `write-index` | `write_markdown_index` | `outputPath`：`.tmp/notes-index.md`；`notes`：`{ "$step": "read-notes", "path": "structuredContent.notes" }` |

保存并运行工具链后，第一步会读取示例 Markdown 笔记，第二步会将其结果写入 `.tmp/notes-index.md`。可在每一步的结果详情中核对实际参数与服务器返回内容。真实浏览器冒烟检查会启动应用、连接本地示例服务器并验证连续两步调用：

```sh
npm run smoke:tool-chains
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

在工具调试页连接 MCP 服务器后，打开“工具目录”可搜索当前连接中的工具。目录支持按名称、描述、输入字段和标签筛选，也可将高频工具加入收藏。收藏会保存在应用工作区，刷新页面或重启应用后仍然保留。选择工具可查看输入定义、必填项和示例值；填写参数并运行后，结果详情会提供本次调用对应的 Python 与 TypeScript 示例及复制入口。示例使用本次调用的工具名称和参数，复制后可按项目需要继续修改。

### 预览并导出工具目录

连接 MCP 服务器后打开“工具目录”，即可预览服务器提供的工具名称、用途描述和输入参数说明。选择“导出 Markdown”会下载一份简体中文目录，按服务器和工具整理描述、参数名称、类型、必填状态及说明，适合分享给团队或存档。连接多个服务器时，导出的目录会汇总当前已连接服务器的工具。

可用随附的本地 MCP 服务器实际连接并生成目录：

| 字段 | 值 |
| --- | --- |
| 名称 | 问候示例 |
| 命令 | `node` |
| 参数 | `examples/connection-playground-server.mjs` |
| 工作目录 | 仓库根目录 |

连接后打开“工具目录”查看 `greet` 工具的用途和参数说明，再导出 Markdown 文件。浏览器冒烟检查会启动真实应用并连接本地示例服务器，核对目录预览和导出的 Markdown 内容：

```sh
npm run smoke:tool-catalog
```

### 收藏常用工具并快速调用

在工具列表或“工具目录”打开工具详情后，点击“收藏”即可加入收藏列表；再次点击可取消收藏。回到工具浏览首页后，可在“常用工具”快捷区看到已收藏工具及其所属连接和连接状态。打开收藏工具时，可直接选择该工具已有的参数预设；所选参数会填入对应的真实调用表单，仍可在运行前修改。后续调用也会记入现有调用记录。若服务器暂不可用，收藏仍会保留；存在已保存的连接配置时，可点击“重新连接并打开”后继续调用。收藏按服务器和工具名称区分，保存在应用工作目录的 `.tmp/tool-favorites.json` 中，刷新页面和重启应用后仍会保留。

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

## 复制工具调用代码示例

工具调用成功后，结果详情会显示“可复用代码”区域。选择 Python 或 TypeScript 可切换示例，点击复制按钮即可粘贴到项目中。示例包含本次调用的工具名称、参数结构、当前连接方式和 MCP SDK 安装提示，参数值与刚才实际发送的调用一致。名称看起来像密码、令牌或密钥的工具参数会替换为 `<填写工具参数>`，请在运行前补上需要的值。

可以用仓库中的问候工具试用：启动 `npm run dev`，在连接面板添加 stdio 连接，命令填 `node`，参数填 `examples/tool-recipes/greeting-server.mjs`，工作目录设为仓库根目录。连接后打开“工具目录”，调用 `compose_greeting`，例如填写 `name` 为 `Mira`、`style` 为 `warm`。在结果详情中切换两种语言并复制，示例中的工具名和参数会对应这次调用。

示例会沿用当前连接配置中的非敏感部分：stdio 命令、参数和工作目录，或 Streamable HTTP 地址、路径及非凭据查询参数。连接密钥不会写入示例；识别出的凭据查询参数会保留参数名，并将值替换为“填写连接凭据”占位值。若 HTTP 地址使用 Basic Auth，示例会移除 URL 中的用户名和密码，并提示通过 `MCP_AUTH_USERNAME` 与 `MCP_AUTH_PASSWORD` 环境变量填写。运行前请补齐凭据，并避免把密钥写入代码或提交到版本库。

运行浏览器冒烟检查可启动应用并连接真实的本地 MCP 示例服务器，调用 `compose_greeting`，核对两种语言示例中的工具参数、连接说明、复制结果与凭据脱敏：

```sh
npm run smoke:tool-snippet-export
```

## MCP 工具批量运行

在“工具目录”中选择同一个 MCP 工具，点击“批量运行”即可粘贴多行参数或导入 CSV。界面会展示列映射、默认值和逐行预览；执行前会再次列出工具、目标服务器和行数。导入数据只会保存成待执行批次，确认后才会调用真实 MCP 工具。结果按行保存在 `.tmp/tool-batches.json`，可勾选失败行、修正参数后重跑，也可下载包含原始参数、状态、文本结果和错误信息的 CSV。

仓库附带真实 MCP SDK 编写的只读文件检索服务器。先启动 Studio，在工具调试页保存并连接以下服务器：

| 字段 | 值 |
| --- | --- |
| 名称 | 本地文件检索示例 |
| 命令 | `node` |
| 参数 | `examples/tool-batch/server.mjs examples/tool-batch/library` |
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
PATH="$PWD/bin:$PATH" mcp-bridge resources list
mcp-bridge resources read 'example://resource-reader/people/Ada'
```

在命令末尾添加 `--json` 可输出 JSON。`resources list` 会根据服务器分页信息读取全部资源与模板。要连接随附示例，在连接表单中使用命令 `node`、参数 `examples/resource-reader/server.mjs` 和仓库根目录作为工作目录。连接后可读取 Markdown 指南，或使用“人物档案”模板获取 JSON。

```sh
node scripts/smoke-resource-reader.mjs
```

## 连接其他服务器与 HTTP 桥接

stdio 连接需要可执行命令、逐行填写的参数和可选工作目录。Streamable HTTP 连接需要填写服务地址。连接配置可以保存在当前工作区，之后可从浏览器重新连接。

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

## 多步骤工作流

“多步骤工作流”可保存由多个 MCP 工具组成的流程并声明流程输入。参数可用 `{ "$input": "filePath" }` 引用流程输入，或用 `{ "$step": "read", "path": "structuredContent.content" }` 引用前序步骤结果。运行时会逐步展示解析后的参数与结果，也可在保留已有前序结果时重跑某一步。流程保存在当前浏览器的本地存储中，支持 JSON 导入和导出。

浏览器通过 `POST /api/workflows/run-step` 逐步运行流程。服务会解析输入和前序结果引用，再将真实工具调用转发给当前 MCP 服务器。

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
npm run test:workflow
npm run test:playground
npm run test:protocol
npm run test:resource-packs-exports
npm run smoke:resource-packs
npm run smoke:resource-reader
npm run smoke:resource-browser
npm run test:openapi
npm run build
```

浏览器冒烟检查需要 Playwright Chromium。可将浏览器安装在仓库内的 `.cache/playwright` 目录：

```sh
PLAYWRIGHT_BROWSERS_PATH=.cache/playwright npx playwright install chromium
```
