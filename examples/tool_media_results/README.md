# 工具媒体结果示例

此目录包含一个使用官方 MCP SDK 的本地 stdio 服务器。它提供混合媒体、纯文字和不受浏览器支持的音频工具，便于在 Studio 的工具调试页中验证真实 MCP 调用结果。

## 启动并连接

在仓库根目录启动 Studio：

```sh
npm ci
npm run dev
```

在工具调试页的连接表单中填写以下信息并连接：

| 字段 | 值 |
| --- | --- |
| 名称 | 工具媒体结果示例 |
| 命令 | `node` |
| 参数 | `examples/tool_media_results/server.mjs` |
| 工作目录 | 仓库根目录 |

服务也可以由任何 MCP stdio 客户端按上述命令启动。要在仓库根目录通过官方 SDK 实际启动并调用它，可运行：

```sh
node scripts/smoke-tool-media-results.mjs
```

连接后运行 `show_media_gallery`。结果依次包含说明文字、图片、另一段文字和 WAV 音频。运行 `get_text_note` 可检查普通文字结果，运行 `get_unsupported_audio` 可下载浏览器不支持直接播放的短 CAF 音频。

## 返回文件

| 文件 | MCP MIME 类型 | 内容 |
| --- | --- | --- |
| `assets/暮色山谷.png` | `image/png` | 本地绘制的暮色山谷原创插画 |
| `assets/提示音.wav` | `audio/wav` | 以 22.05 kHz、单声道、16 位 PCM 合成的短三音提示声 |
| `assets/短音符.caf` | `audio/x-caf` | 以 22.05 kHz、单声道、16 位 PCM 合成的短音频，用于检查不受浏览器支持的格式仍可下载 |

服务器直接读取这些文件并通过标准 MCP `image` 与 `audio` 内容块返回其 Base64 数据。下载内容可与本目录中的源文件逐字节核对。
