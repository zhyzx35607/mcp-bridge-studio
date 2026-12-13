import express, { type Router } from "express";
import type { ConnectionProfile } from "../connection_playground/router.js";
import { parseServerConfig, serverConfigFingerprint, type ImportedServerConfig } from "./importer.js";

type ConnectedClient = {
  profile: ConnectionProfile;
  client: {
    listTools: () => Promise<{ tools: Array<{ name: string; description?: string }> }>;
  };
};

type Playground = {
  getProfiles: () => Promise<ConnectionProfile[]>;
  getConnectedClients: () => ConnectedClient[];
  connectProfileAdd: (value: unknown) => Promise<void>;
};

export function createServerImportRouter(playground: Playground): Router {
  const router = express.Router();

  router.post("/preview", (request, response) => {
    try {
      if (typeof request.body?.text !== "string") throw new Error("提供包含 JSON MCP 配置的 text 字符串。");
      response.json({ servers: parseServerConfig(request.body.text) });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  router.post("/import", async (request, response) => {
    try {
      const configs = parseImportServers(request.body?.servers);
      const results: Array<{
        id: string;
        name: string;
        transport: "stdio" | "http";
        status: "added" | "duplicate";
        connectionStatus: "connected" | "failed";
        connected: boolean;
        toolCount: number;
        tools: Array<{ name: string; description?: string }>;
        error?: string;
      }> = [];

      for (const config of configs) {
        const fingerprint = serverConfigFingerprint(config);
        const existing = (await playground.getProfiles()).find((profile) => profileFingerprint(profile) === fingerprint);
        const profile = existing ?? createImportedProfile(config, fingerprint);
        const connectedClient = playground.getConnectedClients().find(({ profile: connected }) => connected.id === profile.id);
        let error: string | undefined;

        if (!connectedClient) {
          try {
            await playground.connectProfileAdd(profile);
          } catch (connectionError) {
            error = redactSecrets(errorMessage(connectionError), config);
          }
        }

        const session = playground.getConnectedClients().find(({ profile: connected }) => connected.id === profile.id);
        const tools = session
          ? await session.client.listTools().then(({ tools: found }) => found.map(({ name, description }) => ({
              name,
              ...(description ? { description } : {}),
            }))).catch(() => [])
          : [];
        const connected = Boolean(session);

        results.push({
          id: profile.id,
          name: profile.name,
          transport: profile.transport,
          status: existing ? "duplicate" : "added",
          connectionStatus: connected ? "connected" : "failed",
          connected,
          toolCount: tools.length,
          tools,
          ...(!connected && error ? { error } : {}),
        });
      }

      response.json({ servers: results });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  return router;
}

function parseImportServers(value: unknown): ImportedServerConfig[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("servers 必须是非空的服务器配置数组。");
  }
  const parsed = value.map((server, index) => {
    if (!isRecord(server)) throw new Error(`servers[${index}] 必须是对象。`);
    const name = typeof server.name === "string" ? server.name.trim() : "";
    if (!name) throw new Error(`servers[${index}] 缺少有效的名称。`);
    return parseServerConfig({ servers: { [name]: server } })[0]!;
  });
  const seen = new Set<string>();
  return parsed.filter((server) => {
    const fingerprint = serverConfigFingerprint(server);
    if (seen.has(fingerprint)) return false;
    seen.add(fingerprint);
    return true;
  });
}

function profileFingerprint(profile: ConnectionProfile): string {
  return serverConfigFingerprint(profile.transport === "stdio"
    ? {
        name: profile.name,
        transport: "stdio",
        command: profile.command,
        args: profile.args,
        ...(profile.cwd !== undefined ? { cwd: profile.cwd } : {}),
        ...(profile.env !== undefined ? { env: profile.env } : {}),
      }
    : {
        name: profile.name,
        transport: "http",
        url: profile.url,
        ...(profile.headers !== undefined ? { headers: profile.headers } : {}),
      });
}

function createImportedProfile(config: ImportedServerConfig, fingerprint: string): ConnectionProfile {
  const id = `server-import-${fingerprint.slice("sha256:".length)}`;
  return config.transport === "stdio"
    ? {
        id,
        name: config.name,
        transport: "stdio",
        command: config.command,
        args: config.args,
        ...(config.env !== undefined ? { env: config.env } : {}),
        ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
      }
    : {
        id,
        name: config.name,
        transport: "http",
        url: config.url,
        ...(config.headers !== undefined ? { headers: config.headers } : {}),
      };
}

function redactSecrets(message: string, config: ImportedServerConfig): string {
  const secrets = config.transport === "stdio" ? Object.values(config.env ?? {}) : Object.values(config.headers ?? {});
  return secrets.reduce((result, secret) => secret ? result.replaceAll(secret, "[redacted]") : result, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
