# MCP Bridge Studio

## 简介

MCP Bridge Studio 是用于本地开发和试用 MCP 服务器的浏览器工作台。它支持连接本地 stdio 与 Streamable HTTP 服务器，发现工具、资源和提示词，填写参数并查看真实调用结果，也支持将文件系统或 OpenAPI 服务桥接为 MCP HTTP 端点。

## 功能亮点

- **真实连接与连接健康**　保存常用连接，查看连接状态和最近失败原因，使用已保存配置重新连接并发现工具。
- **连接配置导入与导出**　从 MCP 客户端 JSON 预览并选择服务器配置，也可在工具目录中为已连接服务生成、复制或下载 `mcpServers` 或 `servers` JSON，迁移到其他客户端。
- **工具目录与真实调用**　搜索、筛选并查看已连接服务器提供的工具。参数表单依据 MCP `inputSchema` 展示参数类型、必填状态、说明、默认值和示例；真实工具详情还会在可编辑表单后展示 Python、TypeScript MCP SDK 调用示例，并在支持的连接配置下提供 Node.js 示例。必填字段会标明，复制按钮可复制对应代码。SDK 示例是可在工作台外使用的直接 MCP 客户端调用代码，与结果区现有的 HTTP 请求示例（curl）用途不同。填写参数后点击“运行工具”即可真实调用，并查看结构化结果或错误；可修改参数后重试。搜索、查看和复制 JSON 参数模板不会调用工具。
- **单工具调用配方**　将一个工具调用命名保存，设置输入变量和 JSON 示例值，之后可编辑运行输入并重放。
- **可复用的调用**　保存参数预设和含 `{{变量名}}` 的调用模板，搜索调用历史并将指定记录的工具和完整参数恢复到调试表单，查看参数来源、修改后重新运行；也可使用 CSV 或 TSV 批量运行同一工具。
- **MCP 服务结果并排比较**　在两个不同的已连接服务上并行真实运行同名工具，并发送当前表单中的同一组参数；分别查看结果或错误，并可单独复制一侧输出。
- **结果工作台**　固定重要结果，查看原始响应、图片和音频，将对象数组切换为可筛选、排序及导出 CSV 的表格；也可查看成功或错误调用的结果，并预览、下载当前工具调用的 Markdown 记录。
- **工具 Schema 对照与代码导出**　保存 MCP 工具清单快照，比较升级前后的工具增删以及 `inputSchema` 参数类型、必填状态变化，导出 Markdown 目录、Python 或 TypeScript 示例及 curl 命令。
- **多步骤工具流程与配方**　编排多个真实工具调用，将前序结果传入后续步骤，保存流程并查看逐步运行记录。
- **资源、提示词与阅读包**　搜索和读取资源，填写资源模板参数，获取 MCP 提示词消息，将文本资源整理为可导出的阅读包。

## 安装

需要 Node.js 22 或更新版本。在仓库根目录安装依赖。

```sh
npm ci
```

## 一键运行

安装依赖后，选择所需入口。

第一次使用可以直接复制下面两条命令启动工作台。

```sh
npm ci
npm run playground:demo
```

然后打开 <http://127.0.0.1:3000>，在连接面板中添加并连接 MCP 服务器。

| 用途 | 命令 | 浏览器地址 |
| --- | --- | --- |
| 启动工具工作台，在页面中连接 MCP 服务器 | `npm run playground:demo` | <http://127.0.0.1:3000> |
| 自动连接本地资源浏览示例 | `npm run resource-browser:demo` | <http://127.0.0.1:3000/resource-browser/> |
| 将示例文件目录桥接为 MCP HTTP 服务 | `npm run dev -- --demo examples/sample-files` | <http://127.0.0.1:3000/mcp> |

日常开发也可以直接运行 `npm run dev`。默认监听 `127.0.0.1:3000`，可使用 `HOST`、`PORT` 环境变量或 `--port` 参数调整地址。

```sh
npm run dev -- --port 3001
```

构建后运行应用。

```sh
npm run build
npm start
```

## 第一次真实工具调用

### 连接本地 stdio 示例

运行 `npm run playground:demo` 并打开工作台，在连接面板填写以下内容。此命令只启动网页工作台，不会自动启动或连接示例 MCP 服务器。工作目录使用当前仓库根目录的绝对路径，启动参数每行填写一项。

| 字段 | 值 |
| --- | --- |
| 连接名称 | 问候示例 |
| 传输方式 | 本地命令（stdio） |
| 启动命令 | `node` |
| 启动参数 | `examples/connection-playground-server.mjs` |
| 工作目录 | 当前仓库根目录的绝对路径 |

点击“保存连接”，再点击“连接服务器”。连接成功后，工具列表会发现 `greet`。选择它，在参数表单中将 `name` 填为 `Ada`，然后点击“运行工具”。对应的 JSON 参数如下。

```json
{
  "name": "Ada"
}
```

结果应包含 `Hello, Ada.`。`tone` 可选 `friendly` 或 `professional`，`excited` 可控制是否使用感叹号。这个服务器还提供欢迎资源 `example://playground/welcome`。

### 命令行保存并运行工具调用

CLI 保存的调用预设只包含连接 ID、工具名和参数，不会复制连接密钥，也不会自动保存调用历史。保存和列出均不会执行工具；只有明确运行时才会发起真实调用。参数可能包含敏感内容，保存前请检查命令行参数。每个 CLI 命令都会独立启动并退出，因此下方第二次 `run` 会在新的客户端进程中读取此前保存的参数。

下面的本地示例无需外部账号或先启动工作台：先构建正式 CLI，再将仓库内的 stdio MCP 问候服务写入本地连接配置。

```sh
npm run build
mkdir -p .tmp
node --input-type=module <<'NODE'
import { readFile, writeFile } from "node:fs/promises";

const profilePath = ".tmp/connection-playground-profiles.json";
const id = "local-greeting";
let config = { profiles: [] };
try {
  config = JSON.parse(await readFile(profilePath, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const profiles = Array.isArray(config.profiles) ? config.profiles : [];
config.profiles = [...profiles.filter((profile) => profile.id !== id), {
  id,
  name: "本地问候示例",
  transport: "stdio",
  command: process.execPath,
  args: ["examples/connection-playground-server.mjs"],
  cwd: process.cwd(),
}];
config.lastProfileId = id;
await writeFile(profilePath, `${JSON.stringify(config, null, 2)}\n`);
NODE

./bin/mcp-bridge tool-calls save 中文问候 \
  --tool greet \
  --args '{"name":"小林","tone":"professional","excited":true}' \
  --connection local-greeting
./bin/mcp-bridge tool-calls list --connection local-greeting
./bin/mcp-bridge tool-calls run 中文问候 --connection local-greeting
```

真实结果包含 `Good day, 小林!`。再次执行 `run` 会重新启动本地 MCP 服务进程并调用 `greet`。同一连接和工具下再次保存同名预设会更新原参数；运行时也可用 `--args` 临时覆盖参数，覆盖不会改写已保存的参数。如果同一连接中不同工具使用了相同预设名称，可通过 `--tool <工具名>` 指定目标。运行以下命令演示一次性修改，再删除预设：

```sh
./bin/mcp-bridge tool-calls run 中文问候 \
  --connection local-greeting \
  --args '{"name":"小林","tone":"friendly","excited":false}'
./bin/mcp-bridge tool-calls delete 中文问候 --connection local-greeting --tool greet
```

### 连接 Streamable HTTP 示例

保持工作台运行，在另一个终端从仓库根目录启动 HTTP 示例服务器。

```sh
node examples/live-tool-runner-server.mjs
```

在连接面板选择“HTTP 流式传输”，填写连接名称和地址 `http://127.0.0.1:7333/mcp`，再点击“连接服务器”。工具目录会发现 `echo` 和 `intentional_error`。

选择 `echo` 并运行以下参数。

```json
{
  "text": "你好，MCP！"
}
```

结果会回显文本，结构化结果的 `echoed` 字段也会包含相同内容。运行 `intentional_error` 可查看示例服务器返回的 MCP 工具错误：结果带有 `isError: true`，但这表示服务器已响应，并非连接失败。

也可以运行独立的协议冒烟检查，验证正式 MCP SDK 客户端从本地服务发现 `echo`、发送参数并收到一致结果：

```sh
node scripts/smoke_mcp_current_tool_call.mjs
```

检查会以独立进程启动上述 Streamable HTTP 示例服务，在本机临时端口完成真实 MCP 交互，并确认服务进程按预期退出。浏览器工作台中的连接、工具目录和调用路径可用 `npm run smoke:mcp-tool-call-example` 端到端验证。

调用后，结果面板会显示服务器实际返回的结构化内容。工具详情中的 Python、TypeScript MCP SDK 示例可在调用前查看；支持的连接配置还可切换到 Node.js 示例。点击可用的复制按钮即可复制调用代码，便于在本地复现。结果区还可另行生成 Streamable HTTP 的 curl 请求示例；它是 HTTP 传输请求示例，不是 MCP SDK 调用代码。

### 复制并运行 Node.js 调用示例

如果工具详情的“Node.js”标签显示示例且复制按钮可用，点击“复制 Node.js 示例”。如界面提示当前连接配置不支持生成 Node.js 示例，请按界面说明处理或使用其他可用语言。在本地项目中安装官方 MCP SDK，将复制的代码保存为 `.mjs` 文件，再使用 Node.js 22 或更新版本运行。以下命令演示在独立目录中安装依赖：

```sh
mkdir mcp-node-client
cd mcp-node-client
npm init -y
npm install @modelcontextprotocol/sdk
```

将复制的完整代码粘贴到 `call-tool.mjs`，然后运行：

```sh
node call-tool.mjs
```

示例已包含当前工具名称、调用参数和连接方式；需要复用或调整调用时，可编辑示例中的参数。连接凭据会被脱敏：如果代码含有 `<填写连接凭据>` 等占位符，请按服务要求替换；Node.js 示例会将 URL 查询参数值和 HTTP 请求头值改为 `MCP_QUERY_*`、`MCP_HEADER_*` 环境变量，请按生成代码中的变量名设置。若示例注明使用 `MCP_AUTH_USERNAME` 和 `MCP_AUTH_PASSWORD`，请通过环境变量提供 Basic Auth 凭据，而不要将真实凭据提交到代码仓库。例如，在 macOS、Linux 或 Bash 中运行：

```sh
MCP_AUTH_USERNAME='用户名' MCP_AUTH_PASSWORD='密码' node call-tool.mjs
```

在 PowerShell 中可先设置当前终端的变量，再运行脚本：

```powershell
$env:MCP_AUTH_USERNAME = '用户名'
$env:MCP_AUTH_PASSWORD = '密码'
node .\call-tool.mjs
```

命令行冒烟检查会自动启动这个 HTTP 示例，验证工具发现和真实调用。

```sh
npm run smoke:live-tool-runner
```

该检查会启动工作台和本地示例 MCP 服务，通过浏览器连接 Streamable HTTP，发现 `echo` 与 `intentional_error`，调用工具并检查页面错误和 HTTP 5xx。浏览器检查复用已配置的 Chromium，不需要在冒烟前重复下载。

## 保存和复用工具参数预设

参数预设可以保存工具表单中的一组参数，之后再次载入并运行。预设按服务器和工具分别保存，同一工具下不能使用重复名称。

1. 在“工具目录”连接 MCP 服务器，选择工具并填写参数。
2. 在工具详情的“常用参数预设”区域点击“保存当前参数”，输入预设名称并保存。
3. 选择预设后点击“填入参数”，可以修改载入的参数，再点击“运行工具”发起调用。
4. 使用“重命名”或“删除”维护当前工具的预设。

工作区顶部的“参数预设”标签页会列出所有服务器和工具的预设。可以搜索预设、查看保存的 JSON 参数，并点击“载入工具表单”打开对应工具。如果服务器尚未连接，工作台会先尝试使用保存的连接重新连接。

预设保存在应用启动时工作目录下的 `.tmp/tool-form-presets.json`，格式为本地 JSON，应用重启后仍可使用。从其他工作目录启动应用时，会改用该目录下的预设文件。

## 连接状态、失败原因与重新连接

### 保存和查看连接状态

在连接面板填写配置并点击“保存连接”，即可加入“常用连接”。列表支持重命名、删除和再次打开，应用重启后仍可使用已保存的配置。

| 页面状态 | API 状态 | 含义 |
| --- | --- | --- |
| 已连接，当前选中的条目标为当前连接 | `connected` | 已建立可用的 MCP 会话 |
| 未连接 | `disconnected` | 已保存配置，当前没有活动会话 |
| 连接失败 | `error` | 连接尝试失败，或已建立的传输意外关闭 |

失败条目会显示“最近失败”及具体原因。最近尝试时间、最近成功连接时间和失败原因会随连接配置保存在本地，便于重启应用后继续排查。成功重新连接会清除最近失败原因，手动断开会将状态改为未连接并保留最近错误记录。

### 修复失败并重新连接

1. 在“常用连接”中查看“最近失败”的具体内容。
2. 对于 stdio，检查启动命令是否可执行、启动参数是否逐项填写、工作目录及脚本路径是否正确。对于 HTTP，检查服务器进程、端口和 MCP 端点地址。
3. 修正并保存配置，或恢复原服务器，然后点击该条目的“重新连接”。连接面板顶部的“重新连接 ↻”可重试当前配置。
4. 连接成功后查看工具列表，选择一个工具填写参数并调用，确认服务恢复。

连接失败会保留原有条目，可以继续用该条目的已保存配置重试。

工具调用结果中的 MCP 工具错误（例如 `intentional_error` 的 `isError: true`）与连接或传输失败不同：前者已有工具结果，修正参数或服务器逻辑后，在工具表单点击“运行工具”再次调用即可；后者无法取得 MCP 工具结果，传输调用异常时 API 返回 HTTP 502，工作台未建立活动会话时返回 HTTP 409。遇到连接或传输失败时，按上面步骤检查“最近失败”、修复配置或恢复服务器并重新连接，再运行工具。

### 发现服务器工具

常用连接已连接时，点击“发现工具”可打开该服务器的工具列表。未连接或失败时，点击“重新连接”会先建立连接，再发现服务器公开的工具、资源和提示词。

在“工具目录”中可按工具名称、描述、输入字段或服务器名称搜索，并按标签、收藏或最近筛选。选择工具后，详情会显示参数类型、必填状态、说明、默认值和示例。真实工具详情在可编辑参数表单后提供 Python、TypeScript MCP SDK 调用示例，并在支持的连接配置下提供 Node.js 示例；必填字段会明确标注，切换语言后可点击对应的复制按钮复制代码。这些 SDK 代码可直接调用 MCP 服务器，不同于结果区现有的 HTTP 请求示例（curl）。点击“复制 JSON 模板”可复制按该工具 `inputSchema` 生成的参数模板，粘贴后可按需编辑并用于其他客户端或 API 请求。此操作只查看工具定义并复制模板，不会执行工具；要发起真实调用，请填写参数后明确点击“运行工具”。服务器工具变更后，可通过左侧目录的刷新按钮重新读取目录。

### 在工具目录中运行工具

1. 在“工具目录”选择一个已连接的服务器，再选择要调用的工具。
2. 在可编辑表单中按工具的 `inputSchema` 查看字段类型、必填状态和说明并填写参数；示例值位于表单之后，必填字段会明确标注。
3. 调用前可查看 Python、TypeScript MCP SDK 调用示例；支持的连接配置还可查看 Node.js 示例。切换语言并点击可用的复制按钮即可复制代码。此示例可直接调用 MCP 服务器；结果区已有的 curl HTTP 请求示例则展示 Streamable HTTP 传输调用。
4. 点击“运行工具”，工作台会将当前参数发送给所选服务器，并在详情下方显示调用结果。
5. 检查结果内容：成功时查看返回文本、结构化数据或媒体；工具返回错误时查看错误详情。修正参数后再次点击“运行工具”即可重试。若是连接或传输失败，请先修复并重新连接服务器。

点击工具目录右上角的“导出 Markdown”，可下载按已连接服务分组的 `MCP工具目录.md`，其中包含每项工具的名称、说明和参数说明。导出基于当前真实连接重新读取工具清单，不受页面搜索或筛选影响。已保存但未连接的服务会在页面和导出文件中以中文列出，并注明未纳入目录；先连接这些服务再导出即可包含其工具。

### 通过 API 查看和重试

应用运行期间可读取连接列表与当前工作台状态。

```sh
curl http://127.0.0.1:3000/api/connections
curl http://127.0.0.1:3000/api/playground/state
```

`GET /api/connections` 的 `connections` 条目包含 `status`、`health`，并在有记录时提供 `lastError`、`lastAttemptAt` 和 `lastConnectedAt`。`GET /api/playground/state` 的 `profileId` 标识当前配置，`connectionHealth` 按已保存连接 ID 返回健康记录。

将下面的 `CONNECTION_ID` 替换为连接列表中的 ID，即可用已保存配置重新连接。失败响应使用 HTTP 502，并返回具体错误和连接状态。

```sh
curl -X POST http://127.0.0.1:3000/api/connections/CONNECTION_ID/connect
```

## 导入与导出 MCP 客户端配置

### 导入已有配置

在连接面板点击“导入 JSON”，选择文件或粘贴包含 `mcpServers`、VS Code `servers` 的配置。预览识别出的服务器，选择条目并导入常用连接。

```json
{
  "mcpServers": {
    "greeting": {
      "command": "node",
      "args": ["examples/connection-playground-server.mjs"],
      "cwd": "/absolute/path/to/mcp-bridge-studio"
    }
  }
}
```

stdio 配置支持 `command`、`args`、`cwd`、`env`，HTTP 配置支持 `url`、`headers`。连接和健康记录保存在启动应用时工作目录的 `.tmp/connection-playground-profiles.json`。公开 API 会过滤环境变量和请求头中的连接凭据，更新时省略这些字段会保留已保存的值。

### 导出 MCP 客户端配置

在工作区打开“工具目录”，从服务器下拉列表选择已连接的服务。配置导出面板会显示预览和本地路径、环境变量等填写提示；按目标客户端选择 `mcpServers` 或 `servers` 格式，然后复制 JSON 或下载 `.json` 文件。若尚未连接、服务没有工具能力或读取工具列表失败，面板会显示简体中文提示；先在连接面板连接服务并确认工具目录可用后重试。原有“导出 Markdown”工具清单功能仍可继续使用。

stdio 配置沿用已保存的启动命令、参数、工作目录和环境变量名称；HTTP 配置沿用服务器地址和请求头名称。使用前请在目标设备检查本地路径，并补齐本地环境变量或认证信息。生成接口会读取工具列表以确认已连接服务仍可用。

也可以通过 API 获取同一份配置。先从连接列表查看 ID 和状态：

```sh
curl -fsS http://127.0.0.1:3000/api/connections \
  | jq -r '.connections[] | [.id, .name, .status] | @tsv'
```

将 `CONNECTION_ID` 替换为目标连接 ID。默认生成 `mcpServers` 格式；响应包含配置对象 `config`、格式化 JSON 字符串 `preview`，以及需要留意的 `hints`。以下命令保存预览，并显示提示：

```sh
curl -fsS 'http://127.0.0.1:3000/api/connections/CONNECTION_ID/client-config' \
  -o "$TMPDIR/mcp-client-config-response.json"
jq -r '.hints[]?' "$TMPDIR/mcp-client-config-response.json"
jq -r '.preview' "$TMPDIR/mcp-client-config-response.json" > mcp-client-config.json
```

VS Code `servers` 格式可在地址末尾加上 `?format=servers`。检查生成的 JSON 后，再在目标 MCP 客户端导入；使用前在目标设备本地确认路径和凭据，将 `cwd`、脚本路径改为目标设备上的有效路径，并补齐客户端所需的环境变量或 HTTP 请求头。

导出的内容是连接配置，不包含工具调用历史、参数预设或当前连接健康状态。下面是可直接继续编辑的 stdio 配置示例：

```json
{
  "mcpServers": {
    "greeting": {
      "command": "node",
      "args": ["examples/connection-playground-server.mjs"],
      "cwd": "/absolute/path/to/mcp-bridge-studio"
    }
  }
}
```

生成的配置会保留环境变量和 HTTP 请求头的字段名；命中敏感字段名或疑似令牌特征的值会替换为本机填写占位符，其他值会保留。URL 凭据及看起来像密钥的内容、stdio 参数中的疑似令牌也可能被替换。脱敏不能保证识别所有凭据，因此仍要检查 `command`、`args`、`cwd`、服务器地址和生成的 JSON，避免泄露本机路径或秘密。不要把含有凭据的配置提交到代码仓库、发送到公开渠道或交给不可信的 MCP 客户端；stdio 配置只应从可信来源导入，因为连接时会在本机执行命令。

## 工具目录：跨服务器比较与升级对照

连接多个 MCP 服务器后，打开“工具目录”中的“跨服务器工具 Schema 对照”，选择左右两侧的已连接服务器，再选一个工具。工具列表会合并两侧的名称：同名工具会并排展示工具说明、参数类型、必填状态和参数说明，并标出新增、移除或变更的字段；只在一侧存在的工具会明确显示另一侧未找到。比较只读取工具清单，不会执行工具或新增调用记录，适合在调用前核对不同服务器的工具定义。

工具目录也支持将某一服务器的工具清单保存为快照，以便对照该服务器升级前后的变化：

1. 升级服务器前，打开“工具目录”，点击“保存当前快照”。快照会记录服务器标识、名称、保存时间和工具清单，并保存在应用启动目录下的 `.tmp/tool-catalog-diff-snapshots.json`。
2. 升级服务器后，重新连接原服务器，并在“升级前后工具对照”区域选择升级前快照。
3. 点击“查看差异”，页面会展示新增或移除的工具、参数类型、必填状态、参数说明和工具说明变化。

快照仅能与原服务器连接比较，因此需要用保存该快照的连接 ID 重新连接对应服务。也可通过 API 保存快照、读取快照列表并查询差异：

```sh
# 保存当前已连接服务器的工具清单快照
curl -X POST http://127.0.0.1:3000/api/tool-catalog/snapshots \\
  -H 'Content-Type: application/json' \\
  -d '{"serverId":"CONNECTION_ID"}'

# 列出快照，可按连接 ID 筛选
curl 'http://127.0.0.1:3000/api/tool-catalog/snapshots?serverId=CONNECTION_ID'

# 比较指定快照与同一服务器当前的工具清单
curl http://127.0.0.1:3000/api/tool-catalog/snapshots/SNAPSHOT_ID/diff
```

差异响应的 `diff` 对象包含 `addedTools`、`removedTools`、`parameterChanges` 和 `toolDescriptionChanges`。参数变化会返回工具名、参数名、变化类型，以及变化前后的类型、必填状态和说明。

## 复用参数与调用结果

### 并排比较两个 MCP 服务的工具结果

这与上面的工具 Schema 对照不同：Schema 对照只读取工具清单；结果比较会真实调用工具，用于观察两个服务对同一输入的实际响应。

1. 在“工具目录”连接两个不同的 MCP 服务，并打开要比较的工具详情。理想情况下，两侧都提供同名工具；选择的工具名称会原样发送给两个服务。
2. 在当前工具表单填写参数，并在比较区域分别选择第一个和第二个已连接服务器。工作台从当前表单读取一份 JSON 参数，向两侧发送完全相同的内容。
3. 点击“对比运行”。两个工具调用会并行执行；结果卡片会分别显示服务器名称、完成或失败状态及返回结果或错误。单侧失败不会隐藏另一侧已返回的内容。
4. 点击对应结果卡片的“复制结果”，仅复制该侧的输出。两侧调用会分别写入对应服务器和工具的调用记录，可在“调用记录”中查看。

请注意：比较会执行两次实际调用，且两次调用并行发生。若工具会写入或删除数据、发送消息、触发付款或产生其他副作用，请确认重复执行安全后再比较，必要时使用测试环境。表单校验依据当前打开工具的 Schema；如果另一服务缺少同名工具、参数定义不同或不接受相同输入，该侧会单独显示错误。两台服务的状态、数据和权限也可能不同，因此结果不一定完全可比；工作台并不自动判定两份结果是否相等。

可用以下命令运行端到端冒烟检查。脚本会启动工作台和两个隔离的 Streamable HTTP 示例服务，验证同参并行调用、差异提示、修改参数后重新比较、单侧失败时保留另一侧结果，以及单侧结果复制；无需预先启动应用。

```sh
node scripts/smoke_compare_tool_results.mjs
```

- 在“工具目录”打开工具详情，填写表单后点击“保存当前参数”并输入预设名称。选择“常用参数预设”中的条目并点击“填入参数”即可载入；也可重命名或删除所选预设。预设按服务器和工具分别保存，也可以从调用历史另存参数。
- 在“调用模板”中保存连接、工具和参数，使用 `{{变量名}}` 标记每次运行需要填写的值，填写变量后执行。
- 在工具浏览中选择工具并填写参数，点击“保存为配方”可保存单个工具调用。为配方命名后，可为各项工具参数设置变量名和 JSON 示例值。
- 打开工作区的“配方”页运行单工具配方。初次使用时，空列表会提示先在工具浏览中选择工具、填写示例值并保存；已有配方会显示对应的工具与连接。
- 在配方卡片中编辑变量的 JSON 输入并点击“重放配方”。卡片会标明调用成功或失败，显示最近结果或错误及运行时间，并可展开查看 JSON-RPC 请求。
- 在已保存的单工具配方卡片点击“导出 JSON”，可下载可分享的配方定义；导出不会包含本机连接标识或最近运行记录。迁移到另一份本地工作台时，打开目标工作台的“配方”页，点击“导入 JSON”并选择文件；导入后检查目标服务器是否提供同名工具、确认当前 MCP 连接及示例输入，再点击“重放配方”。
- 在“调用记录”中按服务器、工具及关键词搜索参数或结果，并从指定记录恢复调用。
- 在工具浏览中填写参数并点击“运行工具”后，结果区会显示本次调用的 Markdown 预览，记录服务、工具、输入和结果；调用失败或工具返回错误时则记录错误信息。点击“下载 Markdown”可将当前调用保存为 `.md` 文件。常见敏感字段名对应的值会替换为 `[已隐藏]`；这份单次调用记录不同于工具目录导出的完整工具清单。
- 将重要结果固定到“结果工作台”，之后查看完整内容或载入原调用。
- 在结果详情中查看文字、图片、音频和原始响应。对象数组支持表格视图，可筛选、排序、选择列并下载 CSV。
- 在结果详情复制 Python、TypeScript、支持时提供的 Node.js 或 curl 调用示例。根据代码中的占位符填写连接凭据后即可继续使用。
- 升级 MCP 服务前保存工具清单快照，重新连接后对照工具增删、参数类型和必填项变化。

### 从调用历史恢复参数并重新运行

在“调用记录”中按服务器、工具或关键词筛选，选择一条具体记录并将其恢复到当前调试表单。恢复内容包括该记录对应的工具以及完整 JSON 参数（包括嵌套对象和数组）；页面会显示参数来源，便于确认当前表单中的输入来自哪条历史记录。可以在表单中修改参数，再点击“运行工具”发起新的调用。

重跑使用工作台当前连接的凭据，调用历史本身不保存或携带认证信息。新的执行会生成另一条调用记录，原记录及其结果仍可在调用历史中查看。

![调用历史恢复参数并重新运行示意](docs/screenshots/reuse-call-arguments.png)

工具参数预设保存在应用启动时工作目录下的 `.tmp/tool-form-presets.json`，应用重启后仍可载入；若从其他工作目录启动应用，则会使用该目录下的预设文件。

## 多步骤工具流程、配方与批量调用

“工具流程”支持按顺序运行同一服务器上的多个工具。新建流程、选择服务器、添加步骤并填写参数后，可以保存并运行。后续步骤可引用前序结果，引用格式如下。

```json
{
  "$step": "read-notes",
  "path": "structuredContent.notes"
}
```

使用 stdio 连接 `node examples/tool-recipes/server.mjs`，工作目录设为仓库根目录，可试跑以下两步。

| 步骤 ID | 工具 | 参数 |
| --- | --- | --- |
| `read-notes` | `read_notes_directory` | `directory` 填 `examples/tool-recipes/notes` |
| `write-index` | `write_markdown_index` | `outputPath` 填 `.tmp/notes-index.md`，`notes` 填上面的结果引用 |

运行记录会显示每步状态、实际参数和返回结果，生成的索引保存在 `.tmp/notes-index.md`。修正失败步骤后可从该步骤继续运行。

“工具配方”编辑器支持从真实调用结果记录步骤，命名保存后编辑步骤参数并再次执行。这类多步骤配方与上文工作区“配方”页中的单工具调用配方相互独立。在“工具目录”中选择工具并点击“批量运行”，可粘贴 CSV 或 TSV、映射参数字段、预览和校验输入，再逐行调用并导出结果。

迁移多步骤配方时，在源工作台的“工具配方”入口打开配方并点击“导出 JSON”，再在目标工作台同一入口点击“导入 JSON”并选择文件。成功后会打开并保存导入的配方；格式无效或内容无法识别时，页面会显示原因。若目标工作台已有相同配方 ID，导入时会生成新的本地 ID。导入后确认目标环境提供配方引用的 MCP 工具，并检查路径与参数。

配方文件只包含配方定义，不包含 MCP 连接凭据或调用结果。固定步骤参数和输入默认值属于配方定义，会随文件导出；分享前请移除其中的敏感值，将其改为必填的运行时输入且不设置默认值。多步骤配方定义保存在应用启动工作目录下的 `.tmp/two-step-tool-recipes.json`，与“配方”页单工具调用配方的存储和导入流程相互独立。

## 资源、提示词与阅读包

### 在主工作台中使用

使用 Node.js 22 或更新版本，在仓库根目录执行 `npm ci`，再运行 `npm run playground:demo` 并打开 <http://127.0.0.1:3000>。

1. 在连接面板点击“填入资源示例”或“填入提示词示例”，也可填写自己的 MCP 服务器配置。点击“保存连接”，在“常用连接”中找到对应服务卡片。
2. 点击卡片的“浏览资源”，应用会连接该服务器并打开 `/resource-browser/`。选择资源即可读取预览；资源模板需先填写必填参数，再点击“打开资源”。读取成功后可复制或下载内容。
3. 从资源浏览页点击“管理连接”返回工作台，再点击同一卡片的“浏览提示词”。选择模板、填写必填参数并点击“生成对话”，即可按角色查看消息、复制内容或下载 Markdown。

已连接时也可从左侧“资源”或“提示词”目录选择条目。主工作台的资源模板使用“读取资源”按钮。

点击顶部“阅读包”可整理已连接服务器中的文本和 Markdown 资源：在资源库点击“加入阅读包”，调整阅读顺序和标题后保存，并可导出 Markdown 或离线 HTML。

### 浏览资源

运行 `npm run resource-browser:demo` 后打开资源浏览页，即可搜索、读取文本或 JSON、填写模板参数，以及复制或下载资源内容。示例包含以下地址。

- `docs://resource-browser/guide`
- `docs://resource-browser/status`
- `docs://resource-browser/people/{name}`
- `docs://resource-browser/archive.bin`

连接其他服务器后，也可在工作台的“资源”页浏览其资源与模板。“阅读包”支持选取文本资源、预览整理结果并导出。更多资源示例见 [资源浏览器说明](examples/resource-browser/README.md) 和 [资源阅读器说明](examples/resource-reader/README.md)。

### 使用提示词模板

在连接面板点击“填入提示词示例”并连接，或自行连接 `node examples/prompt-workbench/server.mjs`。打开左侧“提示词”，选择 `meeting_follow_up`、`project_update` 或 `reference_note`，填写参数并获取消息。结果按角色展示，可复制单条消息或下载完整对话 Markdown。

若消息包含资源链接，点击“在资源浏览器中打开：…”会在新页面中打开同一服务器的对应资源并读取预览，原提示词页面会保留。

### 浏览失败时恢复

1. 在工作台“常用连接”中检查对应服务卡片的连接状态和“最近失败”；资源浏览页可通过“管理连接”返回。确认 stdio 命令、脚本路径与工作目录正确，或 HTTP 服务及端点可用。
2. 修正并保存配置或恢复服务器后，点击卡片的“重新连接”，再使用“浏览资源”或“浏览提示词”进入对应页面。
3. 模板调用失败时，检查是否已填写全部必填参数，再点击“打开资源”（主工作台为“读取资源”）或“生成对话”重试。
4. 资源列表未更新时点击“刷新列表”，重新选择资源或点击“重新读取”；提示词列表可通过主工作台的目录刷新按钮重新发现，再选择模板生成对话。

### 命令行读取资源

命令行资源阅读器使用最近保存的连接配置。以下命令适用于连接了仓库中的 `examples/resource-reader/server.mjs` 示例之后。

```sh
npm run build
./bin/mcp-bridge resources list
./bin/mcp-bridge resources read 'example://resource-reader/people/Ada'
```

添加 `--json` 可输出 JSON。

## HTTP 桥接与 OpenAPI 导入

文件系统桥接可将目录通过 `/mcp` 提供给 MCP 客户端。将下面的目录参数替换为需要提供的本地目录即可运行。

```sh
npm run dev -- --demo examples/sample-files
```

导入 OpenAPI 描述时，可使用本地 JSON、YAML 文件或 URL。工作台的“OpenAPI”页面提供预览、试调用和启用桥接入口，也可用命令行运行随附示例。

先启动示例 HTTP API。

```sh
node examples/petstore-server.mjs
```

再从另一个终端导入并启动 MCP 桥接。

```sh
npm run build
./bin/mcp-bridge import-openapi examples/petstore.yaml --serve --port 7331
```

MCP 客户端可连接 <http://127.0.0.1:7331/mcp>。

## 开发检查

安装依赖后运行核心检查。

```sh
npm test
```

`npm test` 聚合类型检查、构建、协议和存储检查，以及本地 MCP 服务器的连接、发现、调用和失败恢复流程。该命令需要 Node.js 22 或更新版本。

### 连接健康冒烟检查

```sh
npm run smoke:connection-health
```

该检查通过真实应用 API 和本地 stdio MCP 示例完成以下流程。

1. 保存连接并建立会话，发现工具并调用 `greet`。
2. 停止示例服务器，检查失败状态和具体错误原因。
3. 验证失败的重新连接仍保留配置和错误记录。
4. 恢复服务器，使用同一已保存连接重新连接，再次发现并调用工具。
5. 重启应用，检查连接健康记录的持久化结果。

`npm test` 和 `smoke:connection-health` 均可在安装 npm 依赖后直接运行，无需安装 Chromium。

### 工具工作台端到端冒烟检查

```sh
PLAYWRIGHT_BROWSERS_PATH=/root/.cache/ms-playwright npm run smoke:tool-playground
```

该检查启动本地 Streamable HTTP 示例服务和网页工作台，用浏览器连接并跨分页发现工具，实际调用 `echo` 与 `intentional_error`，检查页面中的成功和错误结果，以及 Python、TypeScript 示例的复制内容。浏览器检查复用已配置的 Chromium，不需要重复下载。

### 在正式工作台中试跑 MCP 工具

启动正式工作台后，打开 `http://127.0.0.1:3000`，进入“工具目录”，在“连接 MCP 服务”中填写命令、参数和工作目录并点击“连接”。连接成功后，工具目录会列出服务端发现的工具；选择工具即可按 `inputSchema` 填写参数，点击“运行工具”发起真实调用。结果区域会展示结构化输出、文本输出或 MCP 服务返回的错误，便于直接判断参数是否正确。

```sh
npm run playground:demo
```

也可以用正式工作台入口运行一次完整的本地试跑冒烟检查：

```sh
PLAYWRIGHT_BROWSERS_PATH=/root/.cache/ms-playwright node scripts/smoke_tool_tryout.mjs
# 等价入口
PLAYWRIGHT_BROWSERS_PATH=/root/.cache/ms-playwright npm run smoke:tool-tryout
```

该检查会真实启动工作台和本地 stdio MCP 服务，验证工具发现、空白 `name` 参数导致的服务端错误、修正为 `Ada` 后的成功调用及结果展示，并确认没有浏览器 `console.error`、`pageerror` 或 HTTP 5xx。它不会使用模拟工具调用。

### 单工具配方浏览器冒烟检查

```sh
node scripts/smoke_call_recipes.mjs
```

该检查启动隔离的工作台和问候语 MCP 示例服务，通过浏览器验证配方空列表、保存并重新载入配方、修改输入后重放真实 MCP 调用，以及页面和服务端保存的结果与运行时间。浏览器检查复用已配置的 Chromium，不需要重复下载。

### 工具参数预设真实端到端冒烟检查

```sh
node scripts/smoke_saved_tool_inputs.mjs
```

该检查通过浏览器验证工具参数预设的命名保存、载入、重命名和删除，并向本地 MCP 示例服务发起真实工具调用。浏览器检查复用已配置的 Chromium，不需要重复下载。

### 按功能运行检查

| 检查范围 | 命令 |
| --- | --- |
| TypeScript 类型与构建 | `npm run typecheck`、`npm run build` |
| 浏览器连接 Streamable HTTP 并调用本地 MCP 工具 | `npm run smoke:live-tool-runner` |
| 网页工具工作台真实调用、结果展示与示例复制 | `npm run smoke:tool-playground` |
| 工具输入保留、重复调用与 MCP 工具错误后的恢复 | `npm run smoke:tool-playground-recovery` |
| 当前提交的真实 MCP 工具目录错误结果展示与恢复 | `node scripts/smoke_current_head_ci_recovery.mjs` |
| 连接保存与重开 | `npm run smoke:connections` |
| 工具目录数据与浏览器流程 | `npm run test:tool-catalog`、`npm run smoke:tool-catalog` |
| 工具详情中的 Python、TypeScript MCP SDK 调用示例与复制 | `npm run smoke:mcp-tool-call-example` |
| 参数表单与调用历史 | `npm run smoke:tool-forms`、`npm run smoke:tool-call-history` |
| 从指定调用历史恢复完整工具参数、查看参数来源、编辑并重新运行 | `node scripts/smoke_reuse_call_arguments.mjs` |
| 单工具配方浏览器流程 | `node scripts/smoke_call_recipes.mjs`（使用已配置的 Chromium） |
| 工具参数预设命名保存、载入、重命名、删除与真实调用 | `node scripts/smoke_saved_tool_inputs.mjs`（使用已配置的 Chromium） |
| 单工具配方导入导出与跨连接重放 | `node scripts/smoke_recipe_export.mjs` 或 `npm run smoke:recipe-sharing`（使用已配置的 Chromium） |
| 多步骤工具流程与配方 | `npm run smoke:tool-workflows`、`npm run smoke:tool-chains`、`npm run smoke:tool-recipes` |
| 资源与提示词 | `npm run smoke:resource-browser`、`npm run smoke:resource-reader`、`npm run smoke:prompt-templates`、`npm run smoke:prompt-resource-browser` |
| 客户端配置导入与真实调用 | `npm run smoke:local-tool` |

### 工具目录运行与验证

运行 `npm run playground:demo` 并打开 `http://127.0.0.1:3000`，在工作台中选择“工具目录”。连接 MCP 服务后即可搜索工具、查看参数定义、运行真实调用并查看结果；工具目录也可导出 Markdown 清单。端到端冒烟会自行启动隔离的工作台和两个本地 MCP 示例服务，无需手动启动示例服务：

```sh
npm run smoke:tool-catalog
```

此命令验证真实目录展示、工具调用、Python 与 TypeScript 示例复制及 Schema 对照；数据层回归检查可单独运行 `npm run test:tool-catalog`。浏览器冒烟使用下方“浏览器冒烟检查”中配置的 Chromium 路径。

单独验证工具详情中的 Python、TypeScript MCP SDK 调用示例及复制功能，可运行：

```sh
npm run smoke:mcp-tool-call-example
```

### 浏览器冒烟检查

浏览器检查使用 Playwright 配套的 Chromium。当前工作区已预装 Chromium，复用 `/root/.cache/ms-playwright`，不需要重复下载浏览器。其他环境请将 `PLAYWRIGHT_BROWSERS_PATH` 指向该环境已有的 Playwright 浏览器缓存。

```sh
PLAYWRIGHT_BROWSERS_PATH=/root/.cache/ms-playwright npm run smoke:local-tool
```

后续浏览器检查沿用相同的 `PLAYWRIGHT_BROWSERS_PATH`。所有脚本入口可在 [package.json](package.json) 中查看。

### 调用历史参数恢复端到端冒烟

从仓库根目录安装依赖，并按上面的说明设置 Chromium 路径，然后执行：

```sh
npm ci
PLAYWRIGHT_BROWSERS_PATH=/root/.cache/ms-playwright node scripts/smoke_reuse_call_arguments.mjs
```

脚本会自行启动隔离的本地工作台和 stdio MCP 示例服务，并通过 Chromium 在界面中完成真实调用、读取历史记录、恢复完整参数、修改字段和再次调用。它会核对 MCP 服务收到的完整参数与表单一致、结果显示正确，且再次调用新增记录而不覆盖原记录；浏览器页面错误或 HTTP 5xx 也会导致检查失败。

### 资源与提示词浏览检查

设置上述 Chromium 路径后，运行 `npm run smoke:prompt-resource-browser`。该检查使用真实本地 MCP 服务验证连接保存、服务卡片跳转、资源预览、空结果与读取失败提示，以及提示词生成。

可选设置 `PROMPT_RESOURCE_BROWSER_ARTIFACT_DIR`，将检查截图保留到指定目录；不设置时无需保留截图。

```sh
PLAYWRIGHT_BROWSERS_PATH=/root/.cache/ms-playwright \
PROMPT_RESOURCE_BROWSER_ARTIFACT_DIR="$TMPDIR/prompt-resource-browser-artifacts" \
npm run smoke:prompt-resource-browser
```

### 当前提交 CI 故障与恢复验证

官方运行 `50143282982` 对应提交 `a6b1489f83513d1f829056973f0dfb678cdd3333`（2026 年 12 月 17 日），公开检查记录确认首个失败步骤为 `npm run smoke:tool-catalog`。GitHub 公开运行信息未提供失败断言详情，读取该任务日志的 API 返回 HTTP 403，因此不能把推测写成已确认的 CI 原始报错。根据本地测试流程，复制冒烟会连续复制 Python 和 TypeScript 示例；上一轮“已复制”提示在下一次点击时可能仍可见，旧测试可能误把上次提示当成新结果并过早读取剪贴板。现已让测试先等提示复位，在点击前等待明确的成功或失败反馈，并继续严格断言复制成功及剪贴板全文一致。

运行 `node scripts/smoke_current_head_ci_recovery.mjs` 可查看当前本地 `HEAD`，并启动隔离工作台与真实本地 MCP 示例服务，验证工具目录列出工具、实际调用 `intentional_error` 后展示错误结果、随后 `echo` 成功且结果区恢复；浏览器错误或 HTTP 5xx 会使冒烟失败。命令仅在端到端断言全部通过时以状态码 0 结束。复制回归单独运行 `npm run smoke:tool-catalog`。最终推送提交的官方检查状态需再按对应 `head_sha` 核对。
