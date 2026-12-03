import assert from "node:assert/strict";
import { resolveStepArguments, summarizeWorkflow, validateWorkflow } from "../src/workflow_composer/workflow.ts";

const workflow = validateWorkflow({
  id: "read-fixture",
  name: "Read a fixture",
  description: "Select a file, then pass its path to the reader.",
  inputs: [{ name: "directory", label: "Fixture directory", required: true }],
  steps: [
    { id: "listing", tool: "list_directory", arguments: { path: { $input: "directory" } } },
    { id: "reader", tool: "read_file", arguments: { path: { $step: "listing", path: "structuredContent.entries.0.path" } } },
  ],
});

assert.deepEqual(resolveStepArguments(workflow, "listing", { directory: "/fixtures" }, {}), { path: "/fixtures" });
assert.deepEqual(
  resolveStepArguments(workflow, "reader", {}, {
    listing: { structuredContent: { entries: [{ path: "/fixtures/hello.txt" }] } },
  }),
  { path: "/fixtures/hello.txt" },
);
assert.match(summarizeWorkflow(workflow), /Read a fixture · 2 steps[\s\S]*Inputs: Fixture directory[\s\S]*1\. list_directory[\s\S]*2\. read_file/);
assert.throws(() => validateWorkflow({
  id: "bad-order",
  name: "Bad order",
  steps: [
    { id: "first", tool: "read_file", arguments: { path: { $step: "later", path: "structuredContent.path" } } },
    { id: "later", tool: "list_directory", arguments: {} },
  ],
}), /earlier step/);

console.log("Workflow smoke passed: input and prior-output mappings resolve and summaries describe the steps.");
