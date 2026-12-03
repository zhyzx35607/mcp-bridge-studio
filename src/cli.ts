#!/usr/bin/env node
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [subcommand, ...args] = process.argv.slice(2);

function usage(): never {
  console.error("Usage: mcp-bridge import-openapi <file-or-url> --serve [--port 7331]");
  process.exit(2);
}

if (subcommand === "--help" || subcommand === "-h" || subcommand === undefined) {
  console.log("MCP Bridge\n\nUsage:\n  mcp-bridge import-openapi <file-or-url> --serve [--port 7331]");
  process.exit(0);
}
if (subcommand !== "import-openapi") usage();

let source: string | undefined;
let port = "7331";
let serve = false;
for (let index = 0; index < args.length; index += 1) {
  const argument = args[index]!;
  if (argument === "--serve") {
    serve = true;
  } else if (argument === "--port") {
    port = args[++index] ?? usage();
  } else if (argument.startsWith("--")) {
    console.error(`Unknown option: ${argument}`);
    usage();
  } else if (!source) {
    source = argument;
  } else {
    console.error(`Unexpected argument: ${argument}`);
    usage();
  }
}
if (!source || !serve || !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) usage();

const here = path.dirname(fileURLToPath(import.meta.url));
const sourceMode = import.meta.url.endsWith(".ts");
const serverPath = path.join(here, sourceMode ? "server.ts" : "server.js");
const child = spawn(process.execPath, [
  ...(sourceMode ? ["--import", "tsx"] : []),
  serverPath,
  "--openapi",
  source,
  "--port",
  port,
], { stdio: "inherit", env: process.env });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => child.kill(signal));
}
child.once("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.once("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exitCode = code ?? 1;
});
