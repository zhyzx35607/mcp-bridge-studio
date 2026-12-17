import { execFileSync, spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const headSha = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: projectRoot,
  encoding: "utf8",
}).trim();

console.log(`当前提交恢复冒烟开始：${headSha}`);
const result = spawnSync(process.execPath, [resolve(projectRoot, "scripts/smoke_tool_playground_recovery.mjs")], {
  cwd: projectRoot,
  env: process.env,
  stdio: "inherit",
});

if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

console.log(`当前提交恢复冒烟通过：${headSha}`);
