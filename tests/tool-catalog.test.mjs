import assert from "node:assert/strict";
import { getCatalogInputFields, toCatalogTool } from "../src/tool_catalog/catalog.ts";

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
