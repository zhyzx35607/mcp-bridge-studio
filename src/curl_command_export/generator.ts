import type { ConnectionProfile } from "../connection_playground/router.js";

export type CurlCommandExport = {
  description: string;
  command: string | null;
};

const secretNames = new Set([
  "token", "secret", "password", "passwd", "key", "apikey", "auth", "authorization", "bearer",
  "credential", "cookie", "signature", "sig", "session",
]);
const secretPlaceholder = "<填写连接凭据>";
const argumentPlaceholder = "<填写工具参数>";
const hiddenValue = "<已隐藏>";
const protocolVersion = "2025-06-18";

function isSecretName(value: string): boolean {
  const normalized = value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  const words = normalized.split("_");
  return words.some((word) => secretNames.has(word)) || secretNames.has(normalized.replaceAll("_", ""));
}

function safeUrl(value: string): { url: string; hasCredentials: boolean } {
  const endpoint = new URL(value);
  const hasCredentials = Boolean(endpoint.username || endpoint.password);
  endpoint.username = "";
  endpoint.password = "";
  endpoint.hash = "";

  const parameters = [...endpoint.searchParams.entries()];
  endpoint.search = "";
  for (const [name, parameterValue] of parameters) {
    endpoint.searchParams.append(name, isSecretName(name) ? secretPlaceholder : parameterValue);
  }
  return {
    url: endpoint.toString(),
    hasCredentials: hasCredentials || parameters.some(([name]) => isSecretName(name)),
  };
}

function sanitizeText(value: string): string {
  return value
    .replace(/\bBearer\s+[^\s,;"']+/gi, `Bearer ${hiddenValue}`)
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9_-]{12,})\b/gi, hiddenValue)
    .replace(/(["'])([a-z][a-z0-9_.-]*)\1(\s*:\s*)("(?:\\.|[^"\\])*"|'[^']*')/gi,
      (match, quote: string, name: string, separator: string) =>
        isSecretName(name) ? `${quote}${name}${quote}${separator}${JSON.stringify(hiddenValue)}` : match)
    .replace(/(^|[=,;\s])([a-z_][a-z0-9_.-]*)(\s*=\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
      (match, boundary: string, name: string, assignment: string, assignedValue: string) =>
        isSecretName(name) ? `${boundary}${name}${assignment}${hiddenValue}` : match)
    .replace(/(^|\n)(\s*([a-z][a-z0-9-]*)\s*:\s*)([^\r\n]*)/gi,
      (match, boundary: string, prefix: string, name: string) =>
        isSecretName(name) ? `${boundary}${prefix}${hiddenValue}` : match)
    .replace(/https?:\/\/[^\s<>"']+/gi, (candidate) => {
      try {
        const endpoint = safeUrl(candidate);
        return endpoint.hasCredentials ? endpoint.url : candidate;
      } catch {
        return candidate;
      }
    });
}

function safeValue(value: unknown, secretReplacement = hiddenValue, keyIsSecret = false): unknown {
  if (keyIsSecret) return secretReplacement;
  if (typeof value === "string") return sanitizeText(value);
  if (Array.isArray(value)) return value.map((item) => safeValue(item, secretReplacement));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      safeValue(item, secretReplacement, isSecretName(key)),
    ]));
  }
  return value;
}

function pretty(value: unknown, secretReplacement = hiddenValue): string {
  const sanitized = safeValue(value, secretReplacement);
  if (sanitized === undefined) return "无返回内容。";
  const text = JSON.stringify(sanitized, null, 2) ?? "null";
  if (text.length <= 12_000) return text;
  return `${text.slice(0, 12_000)}\n…（内容过长，已截断）`;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function requestBody(toolName: string, args: Record<string, unknown>): string {
  const safeArgs = safeValue(args, argumentPlaceholder) as Record<string, unknown>;
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: toolName, arguments: safeArgs },
  });
}

function curlCommand(toolName: string, args: Record<string, unknown>, profile: ConnectionProfile): string | null {
  if (profile.transport !== "http") return null;

  let endpoint: { url: string; hasCredentials: boolean };
  try {
    endpoint = safeUrl(profile.url);
  } catch {
    return null;
  }

  const url = shellQuote(endpoint.url);
  const initializeBody = shellQuote(JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: "mcp-curl-example", version: "1.0.0" },
    },
  }));
  const call = shellQuote(requestBody(toolName, args));
  const credentialNote = endpoint.hasCredentials
    ? "# 连接地址中的凭据已隐藏，请先在 ENDPOINT 中填写实际凭据。\n"
    : "";

  return `${credentialNote}#!/usr/bin/env bash
set -eu

# 请在 Bash 中运行，或保存为 .sh 后执行 bash 文件名.sh。
ENDPOINT=${url}
PROTOCOL_VERSION=${shellQuote(protocolVersion)}
HEADERS_FILE="$(mktemp)"
INITIALIZE_RESPONSE_FILE="$(mktemp)"
trap 'rm -f "$HEADERS_FILE" "$INITIALIZE_RESPONSE_FILE"' EXIT

# 初始化 MCP 会话，并读取服务端协商的协议版本和会话 ID（无状态服务可能不返回）。
curl --silent --show-error --dump-header "$HEADERS_FILE" --output "$INITIALIZE_RESPONSE_FILE" \\
  --request POST "$ENDPOINT" \\
  --header 'Content-Type: application/json' \\
  --header 'Accept: application/json, text/event-stream' \\
  --data-binary ${initializeBody}
PROTOCOL_VERSION="$(sed -nE 's/.*"protocolVersion"[[:space:]]*:[[:space:]]*"([^"]+)".*/\\1/p' "$INITIALIZE_RESPONSE_FILE" | head -n 1)"
if [ -z "$PROTOCOL_VERSION" ]; then
  printf '无法读取 MCP 初始化协商的协议版本。\\n' >&2
  exit 1
fi
SESSION_ID="$(awk -F: 'tolower($1) == "mcp-session-id" { sub(/^[^:]*:[[:space:]]*/, ""); sub(/\\r$/, ""); value = $0 } END { print value }' "$HEADERS_FILE")"

SESSION_ARGS=()
if [ -n "$SESSION_ID" ]; then
  SESSION_ARGS+=(--header "Mcp-Session-Id: $SESSION_ID")
fi

# 通知服务端初始化已完成，然后发送本次真实工具调用参数。
curl --silent --show-error --output /dev/null \\
  --request POST "$ENDPOINT" \\
  --header 'Content-Type: application/json' \\
  --header 'Accept: application/json, text/event-stream' \\
  --header "MCP-Protocol-Version: $PROTOCOL_VERSION" \\
  "\${SESSION_ARGS[@]}" \\
  --data-binary '{"jsonrpc":"2.0","method":"notifications/initialized"}'

curl --silent --show-error --include \\
  --request POST "$ENDPOINT" \\
  --header 'Content-Type: application/json' \\
  --header 'Accept: application/json, text/event-stream' \\
  --header "MCP-Protocol-Version: $PROTOCOL_VERSION" \\
  "\${SESSION_ARGS[@]}" \\
  --data-binary ${call}`;
}

/** 为真实工具调用生成中文摘要；Streamable HTTP 连接额外提供可运行的 curl 请求。 */
export function generateCurlCommandExport(
  toolName: string,
  argumentsObject: Record<string, unknown>,
  result: unknown,
  profile: ConnectionProfile,
): CurlCommandExport {
  const safeName = sanitizeText(toolName);
  const transport = profile.transport === "http" ? "Streamable HTTP" : "stdio";
  const description = [
    `工具：${safeName}`,
    `连接方式：${transport}`,
    `实际参数：\n${pretty(argumentsObject, argumentPlaceholder)}`,
    `调用结果：\n${pretty(result)}`,
    profile.transport === "http"
      ? "HTTP 示例先完成 MCP 初始化，再发送本次工具调用；如果连接地址含凭据，会以占位符呈现，请按注释补齐。"
      : "当前连接使用 stdio，无法生成 HTTP 请求示例。",
  ].join("\n\n");

  return {
    description,
    command: curlCommand(toolName, argumentsObject, profile),
  };
}
