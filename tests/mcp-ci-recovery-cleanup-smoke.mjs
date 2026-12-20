import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scratch = await mkdtemp(join(tmpdir(), "mcp-ci-recovery-cleanup-"));

try {
  const result = spawnSync(process.execPath, [resolve(projectRoot, "scripts/smoke_mcp_ci_recovery.mjs")], {
    cwd: projectRoot,
    env: { ...process.env, TMPDIR: scratch, TSX_DISABLE_CACHE: "1", MCP_CI_RECOVERY_INJECT_FAILURE: "after-discovery" },
    encoding: "utf8",
    timeout: 90_000,
  });
  process.stdout.write(result.stdout ?? "");
  process.stdout.write(result.stderr ?? "");
  assert.ifError(result.error);
  assert.equal(result.status, 1, "工具发现后故障必须以状态码 1 退出");
  assert.equal(result.signal, null, "故障进程必须自行退出，而非被测试超时终止");
  assert.match(result.stdout, /真实发现工具：greet/);
  assert.match(result.stderr, /注入故障：工具发现后验证失败清理/);
  assert.doesNotMatch(result.stdout, /真实调用输出：|MCP CI 恢复冒烟通过：/);
  const processId = Number(result.stdout.match(/桥接进程已清理：PID (\d+)/)?.[1]);
  assert.ok(Number.isSafeInteger(processId) && processId > 0, "缺少已清理的桥接进程编号");
  const target = process.platform === "win32" ? processId : -processId;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try { process.kill(target, 0); } catch (error) {
      if (error.code === "ESRCH") break;
      throw error;
    }
    await delay(50);
  }
  assert.throws(() => process.kill(target, 0), { code: "ESRCH" }, "桥接进程及其本地 MCP 子进程必须全部退出");
  assert.deepEqual(await readdir(scratch), [], "故障后必须删除工作目录");
  console.log("故障回归通过：退出码 1，未执行工具调用，桥接进程组与临时目录均已清理。");
} finally {
  await rm(scratch, { recursive: true, force: true });
}
