#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const [subcommand, ...args] = process.argv.slice(2);

function usage(): never {
  console.error("Usage:\n  mcp-bridge resources list [--json]\n  mcp-bridge resources read <uri> [--json]\n  mcp-bridge import-openapi <file-or-url> --serve [--port 7331]");
  process.exit(2);
}

if (subcommand === "--help" || subcommand === "-h" || subcommand === undefined) {
  console.log("MCP Bridge\n\nUsage:\n  mcp-bridge resources list [--json]\n  mcp-bridge resources read <uri> [--json]\n  mcp-bridge import-openapi <file-or-url> --serve [--port 7331]\n\nResource commands use the last connection profile saved by Studio in .tmp/connection-playground-profiles.json.");
  process.exit(0);
}

if (subcommand === "resources") {
  await runResources(args);
} else if (subcommand === "import-openapi") {
  await runOpenApi(args);
} else {
  usage();
}

async function runResources(resourceArgs: string[]): Promise<void> {
  const [action, ...options] = resourceArgs;
  const jsonOutput = options.includes("--json");
  const operands = options.filter((option) => option !== "--json");
  if (options.some((option) => option.startsWith("--") && option !== "--json")) usage();
  if (action === "list" && operands.length !== 0) usage();
  if (action === "read" && operands.length !== 1) usage();
  if (action !== "list" && action !== "read") usage();

  const profilePath = path.resolve(process.cwd(), ".tmp/connection-playground-profiles.json");
  let stored: { profiles?: unknown; lastProfileId?: unknown };
  try {
    stored = JSON.parse(await readFile(profilePath, "utf8")) as typeof stored;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`No saved Studio connection profile was found at ${profilePath}. Connect to a server in Studio first.`);
    }
    throw error;
  }
  const profiles = Array.isArray(stored.profiles) ? stored.profiles.filter(isRecord) : [];
  const profile = profiles.find((item) => item.id === stored.lastProfileId) ?? profiles[0];
  if (!profile) throw new Error(`No saved Studio connection profile was found at ${profilePath}. Connect to a server in Studio first.`);

  const transport = createTransport(profile);
  const client = new Client({ name: "mcp-bridge-cli", version: "1.0.0" });
  try {
    await client.connect(transport);
    if (action === "list") {
      const [resources, templates] = await Promise.all([
        collectPages((cursor) => client.listResources(cursor ? { cursor } : {}), "resources").catch(() => []),
        collectPages((cursor) => client.listResourceTemplates(cursor ? { cursor } : {}), "resourceTemplates").catch(() => []),
      ]);
      if (jsonOutput) {
        console.log(JSON.stringify({ resources, resourceTemplates: templates }, null, 2));
      } else {
        if (resources.length === 0 && templates.length === 0) {
          console.log("This MCP server publishes no resources or resource templates.");
          return;
        }
        if (resources.length > 0) {
          console.log("Resources");
          for (const resource of resources) {
            console.log(`  ${resource.name}  ${resource.uri}${resource.mimeType ? `  (${resource.mimeType})` : ""}`);
            if (resource.description) console.log(`    ${resource.description}`);
          }
        }
        if (templates.length > 0) {
          console.log("Resource templates");
          for (const template of templates) {
            console.log(`  ${template.name}  ${template.uriTemplate}${template.mimeType ? `  (${template.mimeType})` : ""}`);
            if (template.description) console.log(`    ${template.description}`);
          }
        }
      }
    } else {
      const result = await client.readResource({ uri: operands[0]! });
      if (jsonOutput) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      for (const content of result.contents) {
        if ("text" in content) {
          if (content.mimeType?.includes("json")) {
            try {
              console.log(JSON.stringify(JSON.parse(content.text), null, 2));
            } catch {
              console.log(content.text);
            }
          } else {
            console.log(content.text);
          }
        } else {
          console.log(`[${content.mimeType ?? "application/octet-stream"}] base64: ${content.blob}`);
        }
      }
    }
  } finally {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }
}

async function collectPages<T extends "resources" | "resourceTemplates">(
  list: (cursor?: string) => Promise<Record<T, Array<Record<string, unknown>>> & { nextCursor?: string }>,
  key: T,
): Promise<Array<Record<string, unknown>>> {
  const entries: Array<Record<string, unknown>> = [];
  let cursor: string | undefined;
  do {
    const page = await list(cursor);
    entries.push(...page[key]);
    cursor = page.nextCursor;
  } while (cursor);
  return entries;
}

function createTransport(profile: Record<string, unknown>): StdioClientTransport | StreamableHTTPClientTransport {
  if (profile.transport === "stdio") {
    if (typeof profile.command !== "string" || !profile.command) throw new Error("The saved stdio profile has no command.");
    const args = profile.args === undefined ? [] : profile.args;
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) throw new Error("The saved stdio profile has invalid arguments.");
    return new StdioClientTransport({
      command: profile.command,
      args,
      ...(typeof profile.cwd === "string" ? { cwd: profile.cwd } : {}),
      stderr: "inherit",
    });
  }
  if (profile.transport === "http" && typeof profile.url === "string") {
    return new StreamableHTTPClientTransport(new URL(profile.url));
  }
  throw new Error("The saved Studio connection profile has an unsupported transport.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function runOpenApi(importArgs: string[]): Promise<void> {
  let source: string | undefined;
  let port = "7331";
  let serve = false;
  for (let index = 0; index < importArgs.length; index += 1) {
    const argument = importArgs[index]!;
    if (argument === "--serve") {
      serve = true;
    } else if (argument === "--port") {
      port = importArgs[++index] ?? usage();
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
}
