import assert from "node:assert/strict";
import { getCatalogInputFields, toCatalogTool } from "../src/tool_catalog/catalog.ts";
import { renderServerToolCatalogMarkdown } from "../src/server_tool_catalog/markdown.ts";

const tool = toCatalogTool({
  name: "search_files",
  description: "Search a directory for matching files.",
  annotations: { readOnlyHint: true, destructiveHint: false },
  inputSchema: {
    type: "object",
    required: ["query"],
    properties: {
      query: { type: "string", description: "Text to search for." },
      root: { type: "string", default: "./docs" },
    },
  },
}, "server-1", "Files");

assert.equal(tool.id, "server-1:search_files");
assert.equal(tool.capability, "Search");
assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false });
assert.deepEqual(tool.examples[0].arguments, { query: "example search", root: "./docs" });
assert.deepEqual(tool.inputFields.map(({ name, required }) => [name, required]), [
  ["query", true],
  ["root", false],
]);
assert.deepEqual(getCatalogInputFields(tool.inputSchema).map(({ name, exampleValue }) => [name, exampleValue]), [
  ["query", "example search"],
  ["root", "./docs"],
]);

const nestedTool = toCatalogTool({
  name: "search_records",
  description: "Find records with nested filters.",
  inputSchema: {
    type: "object",
    required: ["filters", "labels"],
    properties: {
      filters: {
        type: "object",
        description: "Filter conditions.",
        required: ["query"],
        properties: {
          query: { type: "string", description: "Text to match." },
          limit: { type: "integer" },
        },
      },
      labels: {
        type: "array",
        items: { type: "string", enum: ["active", "archived"] },
      },
      batches: {
        type: "array",
        items: {
          type: "array",
          items: {
            type: "object",
            required: ["key"],
            properties: {
              key: { type: "string", description: "Record key." },
              weight: { type: "number" },
            },
          },
        },
      },
    },
  },
}, "server-2", "Records Service");

const markdown = renderServerToolCatalogMarkdown([nestedTool]);
assert.match(markdown, /服务器：`Records Service`/);
assert.match(markdown, /Find records with nested filters\./);
assert.match(markdown, /`filters`（object，必填）— Filter conditions\./);
assert.match(markdown, /`filters\.query`（string，必填）— Text to match\./);
assert.match(markdown, /`filters\.limit`（integer，选填）— 暂无说明。/);
assert.match(markdown, /`labels`（array<枚举（`"active"`、`"archived"`）>，必填）/);
assert.match(markdown, /`batches\[\]\[\]\.key`（string，必填）— Record key\./);
assert.match(markdown, /`batches\[\]\[\]\.weight`（number，选填）/);
