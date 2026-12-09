#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";

const usage = `用法：
  npm run recipes -- list [--url http://127.0.0.1:3000]       列出已保存的工具配方
  npm run recipes -- replay <配方 ID> [--input 名称=值 ...] [--url URL] 运行配方
  npm run recipes -- export <配方 ID> [文件.json] [--url URL] 导出配方
  npm run recipes -- import <文件.json> [--url URL]         导入配方

请先启动应用并选中一个 MCP 连接。--input 的值会在可能时按 JSON 解析，
例如 --input count=3 会传入数字 3。`;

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
    requirePositional(positional[0], "运行配方时必须提供配方 ID。");
    print(await request(`${apiUrl}/api/recipes/${encodeURIComponent(positional[0])}/replay`, { inputs }));
  } else if (command === "export") {
    requirePositional(positional[0], "导出配方时必须提供配方 ID。");
    const recipe = await request(`${apiUrl}/api/recipes/${encodeURIComponent(positional[0])}/export`);
    if (positional[1]) {
      await writeFile(positional[1], `${JSON.stringify(recipe, null, 2)}\n`);
      console.log(`已将配方“${recipe.name ?? positional[0]}”导出到 ${positional[1]}`);
    } else {
      print(recipe);
    }
  } else if (command === "import") {
    requirePositional(positional[0], "导入配方时必须提供 JSON 文件路径。");
    const recipe = JSON.parse(await readFile(positional[0], "utf8"));
    print(await request(`${apiUrl}/api/recipes/import`, { recipe }));
  } else {
    throw new Error(`未知命令：${command}\n\n${usage}`);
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
      if (!baseUrl) throw new Error("--url 后必须提供服务地址。");
      index += 1;
    } else if (argument === "--input") {
      const input = args[index + 1];
      if (!input) throw new Error("--input 后必须提供 名称=值。");
      const separator = input.indexOf("=");
      if (separator < 1) throw new Error("--input 的格式必须为 名称=值。");
      const name = input.slice(0, separator);
      const rawValue = input.slice(separator + 1);
      try { inputs[name] = JSON.parse(rawValue); }
      catch { inputs[name] = rawValue; }
      index += 1;
    } else if (argument.startsWith("--")) {
      throw new Error(`未知选项：${argument}\n\n${usage}`);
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
  if (!response.ok) throw new Error(payload.error ?? `请求失败，HTTP 状态码为 ${response.status}。`);
  return payload;
}

function print(value) {
  console.log(JSON.stringify(value, null, 2));
}
