#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";

const usage = `Usage:
  npm run recipes -- list [--url http://127.0.0.1:3000]
  npm run recipes -- replay <recipe-id> [--input name=value ...] [--url URL]
  npm run recipes -- export <recipe-id> [file.json] [--url URL]
  npm run recipes -- import <file.json> [--url URL]

The app must be running with an MCP connection selected. Values passed to --input
are parsed as JSON when possible, so --input count=3 sends a number.`;

const [command, ...rest] = process.argv.slice(2);
if (!command || command === "--help" || command === "-h") {
  console.log(usage);
  process.exit(0);
}

const { positional, inputs, baseUrl } = parseArguments(rest);
const apiUrl = baseUrl.replace(/\/$/, "");

try {
  if (command === "list") {
    print(await request(`${apiUrl}/api/recipes`));
  } else if (command === "replay") {
    requirePositional(positional[0], "replay needs a recipe id");
    print(await request(`${apiUrl}/api/recipes/${encodeURIComponent(positional[0])}/replay`, { inputs }));
  } else if (command === "export") {
    requirePositional(positional[0], "export needs a recipe id");
    const recipe = await request(`${apiUrl}/api/recipes/${encodeURIComponent(positional[0])}/export`);
    if (positional[1]) {
      await writeFile(positional[1], `${JSON.stringify(recipe, null, 2)}\n`);
      console.log(`Exported ${recipe.name ?? positional[0]} to ${positional[1]}`);
    } else {
      print(recipe);
    }
  } else if (command === "import") {
    requirePositional(positional[0], "import needs a JSON file path");
    const recipe = JSON.parse(await readFile(positional[0], "utf8"));
    print(await request(`${apiUrl}/api/recipes/import`, { recipe }));
  } else {
    throw new Error(`Unknown command: ${command}\n\n${usage}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

function parseArguments(args) {
  const positional = [];
  const inputs = {};
  let baseUrl = process.env.MCP_RECIPES_URL ?? "http://127.0.0.1:3000";
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--url") {
      baseUrl = args[index + 1];
      if (!baseUrl) throw new Error("--url needs a value");
      index += 1;
    } else if (argument === "--input") {
      const input = args[index + 1];
      if (!input) throw new Error("--input needs name=value");
      const separator = input.indexOf("=");
      if (separator < 1) throw new Error("--input needs name=value");
      const name = input.slice(0, separator);
      const rawValue = input.slice(separator + 1);
      try { inputs[name] = JSON.parse(rawValue); }
      catch { inputs[name] = rawValue; }
      index += 1;
    } else if (argument.startsWith("--")) {
      throw new Error(`Unknown option: ${argument}\n\n${usage}`);
    } else {
      positional.push(argument);
    }
  }
  return { positional, inputs, baseUrl };
}

function requirePositional(value, message) {
  if (!value) throw new Error(`${message}\n\n${usage}`);
}

async function request(url, body) {
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? `Request failed with HTTP ${response.status}`);
  return payload;
}

function print(value) {
  console.log(JSON.stringify(value, null, 2));
}
