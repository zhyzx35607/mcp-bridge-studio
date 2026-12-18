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

function verifyActionsRun(runId) {
  const expectedSha = git("rev-parse", "--verify", "HEAD");
  let run;
  try {
    run = JSON.parse(execFileSync("gh", [
      "api",
      "--method",
      "GET",
      `repos/zhyzx35607/mcp-bridge-studio/actions/runs/${runId}`,
    ], { cwd: projectRoot, encoding: "utf8" }));
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    console.error(`无法读取 GitHub Actions 运行 ${runId}：${detail}`);
    process.exitCode = 1;
    return;
  }

  if (!run || typeof run !== "object" || Array.isArray(run)) {
    console.error(`GitHub Actions 未返回运行 ${runId} 的对象`);
    process.exitCode = 1;
    return;
  }

  let actualSha;
  try {
    actualSha = git("rev-parse", "--verify", "HEAD");
  } catch (error) {
    console.error(`无法复核本地 HEAD：${error.message}`);
    process.exitCode = 1;
    return;
  }
  const result = {
    id: run.id,
    head_sha: run.head_sha,
    current_head_sha: actualSha,
    status: run.status,
    conclusion: run.conclusion,
    html_url: run.html_url,
  };
  console.log(JSON.stringify(result));

  if (String(run.id) !== runId) {
    console.error(`GitHub 返回的运行 ID ${run.id} 与请求的 ${runId} 不一致`);
    process.exitCode = 1;
  } else if (run.head_sha !== expectedSha || actualSha !== expectedSha) {
    console.error(`运行 head_sha、本地起始 HEAD 和结束 HEAD 必须完全一致（${expectedSha}）`);
    process.exitCode = 1;
  } else if (run.status !== "completed") {
    console.error(`GitHub Actions 运行尚未完成：${run.status ?? "缺少 status"}`);
    process.exitCode = 1;
  } else if (run.conclusion !== "success") {
    console.error(`GitHub Actions 结论不是 success：${run.conclusion ?? "缺少 conclusion"}`);
    process.exitCode = 1;
  } else {
    console.log(`GitHub Actions 运行 ${runId} 已成功，head_sha 与当前 HEAD 完全一致`);
  }
}

const arguments_ = process.argv.slice(2);
if (arguments_.length > 0) {
  if (arguments_.length !== 2 || arguments_[0] !== "--verify-actions-run" || !/^\d+$/.test(arguments_[1])) {
    console.error("用法：node scripts/smoke_current_head_ci_recovery.mjs [--verify-actions-run <运行 ID>]");
    process.exitCode = 2;
  } else {
    verifyActionsRun(arguments_[1]);
  }
} else {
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
}
