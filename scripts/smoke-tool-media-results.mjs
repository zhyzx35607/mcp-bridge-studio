import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = path.join(projectRoot, "examples/tool_media_results/server.mjs");
const client = new Client({ name: "tool-media-results-smoke", version: "1.0.0" });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  cwd: projectRoot,
});

try {
  await client.connect(transport);

  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map(({ name }) => name),
    ["show_media_gallery", "get_text_note", "get_unsupported_audio"],
    "stdio 服务会列出全部示例工具",
  );

  const gallery = await client.callTool({
    name: "show_media_gallery",
    arguments: { caption: "Smoke call caption." },
  });
  assert.notEqual(gallery.isError, true, JSON.stringify(gallery, null, 2));
  assert.deepEqual(
    gallery.content.map(({ type }) => type),
    ["text", "image", "text", "audio"],
    "媒体画廊按顺序返回文字、图片、文字和音频内容块",
  );
  assert.equal(gallery.content[0].text, "原创媒体示例：每个内容块都按服务器返回顺序显示。");
  assert.equal(gallery.content[1].mimeType, "image/png");
  assert.equal(gallery.content[2].text, "Smoke call caption.");
  assert.equal(gallery.content[3].mimeType, "audio/wav");
  assert.equal(gallery.content[1]._meta.filename, "暮色山谷.png");
  assert.equal(gallery.content[3]._meta.filename, "提示音.wav");

  const note = await client.callTool({ name: "get_text_note" });
  assert.notEqual(note.isError, true, JSON.stringify(note, null, 2));
  assert.deepEqual(note.content.map(({ type }) => type), ["text"]);
  assert.match(note.content[0].text, /纯文字工具结果/);

  const unsupportedAudio = await client.callTool({ name: "get_unsupported_audio" });
  assert.notEqual(unsupportedAudio.isError, true, JSON.stringify(unsupportedAudio, null, 2));
  assert.deepEqual(unsupportedAudio.content.map(({ type }) => type), ["audio"]);
  assert.equal(unsupportedAudio.content[0].mimeType, "audio/x-caf");
  assert.equal(unsupportedAudio.content[0]._meta.filename, "短音符.caf");

  const expectedMedia = [
    [gallery.content[1], "暮色山谷.png"],
    [gallery.content[3], "提示音.wav"],
    [unsupportedAudio.content[0], "短音符.caf"],
  ];
  for (const [block, filename] of expectedMedia) {
    const assetPath = path.join(projectRoot, "examples/tool_media_results/assets", filename);
    const sourceBytes = await readFile(assetPath);
    assert.deepEqual(Buffer.from(block.data, "base64"), sourceBytes, `${filename} 与磁盘源文件逐字节一致`);
  }

  console.log("MCP 媒体示例冒烟通过：已发现工具、核对混合内容顺序与 MIME 类型，并确认媒体数据和磁盘源文件逐字节一致。");
} finally {
  await client.close().catch(() => {});
}
