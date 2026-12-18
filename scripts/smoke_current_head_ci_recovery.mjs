import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, createWriteStream, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function git(...args) {
  return execFileSync("git", args, { cwd: projectRoot, encoding: "utf8" }).trimEnd();
}

const headSha = git("rev-parse", "--verify", "HEAD");
const evidenceDirectory = mkdtempSync(resolve(process.env.TMPDIR || tmpdir(), "current-head-ci-recovery-"));
const evidencePath = resolve(evidenceDirectory, "results.jsonl");
const checks = [
  { command: "npm run smoke:tool-catalog", name: "tool-catalog" },
  { command: "npm run smoke:tool-playground-recovery", name: "tool-playground-recovery" },
];

console.log(`本地 HEAD ${headSha} 的恢复冒烟记录保存在 ${evidencePath}`);

for (const { command, name } of checks) {
  const gitStatusBefore = git("status", "--porcelain");
  const stdout = `${name}.stdout.log`;
  const stderr = `${name}.stderr.log`;
  const stdoutLog = createWriteStream(resolve(evidenceDirectory, stdout));
  const stderrLog = createWriteStream(resolve(evidenceDirectory, stderr));

  console.log(`正在运行 ${command}`);
  const startedAt = new Date().toISOString();
  const child = spawn(command, { cwd: projectRoot, shell: true, stdio: ["inherit", "pipe", "pipe"] });
  child.stdout.pipe(stdoutLog);
  child.stderr.pipe(stderrLog);
  child.stdout.pipe(process.stdout, { end: false });
  child.stderr.pipe(process.stderr, { end: false });

  const [result] = await Promise.all([
    new Promise((resolveExit) => {
      let launchError;
      child.once("error", (error) => { launchError = error.message; });
      child.once("close", (exitCode, signal) => resolveExit({ exitCode, signal, launchError }));
    }),
    finished(stdoutLog),
    finished(stderrLog),
  ]);
  const finishedAt = new Date().toISOString();

  let headShaAfter = null;
  let gitStatusAfter = null;
  let gitError;
  try {
    headShaAfter = git("rev-parse", "--verify", "HEAD");
    gitStatusAfter = git("status", "--porcelain");
  } catch (error) {
    gitError = error.message;
  }

  appendFileSync(evidencePath, `${JSON.stringify({
    headSha,
    headShaAfter,
    gitStatusBefore,
    gitStatusAfter,
    command,
    startedAt,
    finishedAt,
    ...result,
    stdout,
    stderr,
    gitError,
  })}\n`);

  if (result.exitCode !== 0) {
    console.error(`${command} 失败（${result.launchError ?? result.signal ?? result.exitCode}）`);
  }
  if (gitError) console.error(`无法核对本地 Git 状态（${gitError}）`);
  else if (headShaAfter !== headSha) console.error(`本地 HEAD 从 ${headSha} 变为 ${headShaAfter}`);

  if (result.exitCode !== 0 || gitError || headShaAfter !== headSha) {
    process.exitCode = result.exitCode || 1;
    break;
  }
}

if (!process.exitCode) console.log(`本地 HEAD ${headSha} 的恢复冒烟通过`);
