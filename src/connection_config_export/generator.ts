import type { ConnectionProfile } from "../connection_playground/router.js";

export const connectionConfigExportClients = ["claude-desktop", "cursor", "vscode"] as const;

export type ConnectionConfigExportClient = typeof connectionConfigExportClients[number];

export type ConnectionConfigExport = {
  client: ConnectionConfigExportClient;
  filename: string;
  content: string;
};

export class ConnectionConfigExportError extends Error {}

const clientFiles: Record<ConnectionConfigExportClient, string> = {
  "claude-desktop": "claude_desktop_config.json",
  cursor: "mcp.json",
  vscode: "mcp-config.json",
};

export function isConnectionConfigExportClient(value: unknown): value is ConnectionConfigExportClient {
  return typeof value === "string" && connectionConfigExportClients.some((client) => client === value);
}

export function generateConnectionConfigExport(
  profile: ConnectionProfile,
  client: ConnectionConfigExportClient,
): ConnectionConfigExport {
  if (profile.transport === "http" && client === "claude-desktop") {
    throw new ConnectionConfigExportError("Claude Desktop 的 HTTP 连接需通过设置中的连接器添加，无法导出为本地 JSON 配置。请使用连接器，或改选 Cursor、VS Code Copilot。");
  }
  const server = profile.transport === "stdio"
    ? {
        ...(client === "vscode" ? { type: "stdio" } : {}),
        command: profile.command,
        args: profile.args,
        ...(profile.cwd !== undefined ? { cwd: profile.cwd } : {}),
        ...(profile.env !== undefined ? { env: profile.env } : {}),
      }
    : {
        ...(client === "vscode" ? { type: "http" } : {}),
        url: profile.url,
        ...(profile.headers !== undefined ? { headers: profile.headers } : {}),
      };
  const section = "mcpServers";
  const content = JSON.stringify({ [section]: { [profile.name]: server } }, null, 2);

  return {
    client,
    filename: clientFiles[client],
    content,
  };
}
