import express, { type Express, type Router } from "express";
import { toPublicConnectionProfile, type ConnectionHealth, type ConnectionProfile } from "../connection_playground/router.js";
import {
  ConnectionConfigExportError,
  generateConnectionConfigExport,
  isConnectionConfigExportClient,
} from "../connection_config_export/generator.js";

type Playground = {
  getProfiles: () => Promise<ConnectionProfile[]>;
  saveProfile: (value: unknown) => Promise<ConnectionProfile>;
  renameProfile: (id: string, name: string) => Promise<ConnectionProfile | undefined>;
  deleteProfile: (id: string) => Promise<boolean>;
  getConnectedClients: () => Array<{ profile: ConnectionProfile }>;
  getProfileHealth: (id: string) => ConnectionHealth;
  getProfileReference: () => { id: string; name: string } | undefined;
  connectProfile: (value: unknown) => Promise<void>;
};

export function createConnectionCollection(playground: Playground): { router: Router } {
  const router = express.Router();

  async function state() {
    const connectedIds = new Set(playground.getConnectedClients().map(({ profile }) => profile.id));
    const profiles = await playground.getProfiles();
    const active = playground.getProfileReference();
    return {
      connections: profiles.map((profile) => connectionView(profile, connectedIds.has(profile.id))),
      ...(active ? { activeId: active.id } : {}),
    };
  }

  function connectionView(profile: ConnectionProfile, connected: boolean) {
    const health = playground.getProfileHealth(profile.id);
    const status = connected ? "connected" : health.status === "connected" ? "disconnected" : health.status;
    const currentHealth = { ...health, status };
    return {
      ...toPublicConnectionProfile(profile),
      ...currentHealth,
      status,
      health: currentHealth,
    };
  }

  router.get("/", async (_request, response) => {
    try { response.json(await state()); }
    catch (error) { response.status(500).json({ error: errorMessage(error) }); }
  });

  router.post("/", async (request, response) => {
    try {
      const profile = await playground.saveProfile(request.body?.connection);
      const connected = playground.getConnectedClients().some(({ profile: active }) => active.id === profile.id);
      response.json({ connection: connectionView(profile, connected) });
    } catch (error) { response.status(400).json({ error: errorMessage(error) }); }
  });

  router.patch("/:id", async (request, response) => {
    const name = typeof request.body?.name === "string" ? request.body.name.trim() : "";
    if (!name) {
      response.status(400).json({ error: "请输入连接名称。" });
      return;
    }
    try {
      const profile = await playground.renameProfile(request.params.id, name);
      if (!profile) {
        response.status(404).json({ error: "找不到这个已保存的连接。" });
        return;
      }
      const connected = playground.getConnectedClients().some(({ profile: active }) => active.id === profile.id);
      response.json({ connection: connectionView(profile, connected) });
    } catch (error) { response.status(500).json({ error: errorMessage(error) }); }
  });

  router.delete("/:id", async (request, response) => {
    try {
      if (!await playground.deleteProfile(request.params.id)) {
        response.status(404).json({ error: "找不到这个已保存的连接。" });
        return;
      }
      response.json(await state());
    } catch (error) { response.status(500).json({ error: errorMessage(error) }); }
  });

  router.get("/:id/export", async (request, response) => {
    if (!isConnectionConfigExportClient(request.query.client)) {
      response.status(400).json({ error: "请选择受支持的 MCP 客户端配置格式。" });
      return;
    }
    try {
      const profile = (await playground.getProfiles()).find(({ id }) => id === request.params.id);
      if (!profile) {
        response.status(404).json({ error: "找不到这个已保存的连接。" });
        return;
      }
      response
        .set("Cache-Control", "no-store")
        .json(generateConnectionConfigExport(profile, request.query.client));
    } catch (error) {
      response.status(error instanceof ConnectionConfigExportError ? 400 : 500).json({ error: errorMessage(error) });
    }
  });

  router.post("/:id/connect", async (request, response) => {
    try {
      const profile = (await playground.getProfiles()).find(({ id }) => id === request.params.id);
      if (!profile) {
        response.status(404).json({ error: "找不到这个已保存的连接。" });
        return;
      }
      await playground.connectProfile(profile);
      response.json({ state: await state() });
    } catch (error) {
      response.status(502).json({
        error: `连接失败：${errorMessage(error)}。请检查 MCP 服务器是否可启动，以及启动命令、参数或 HTTP 地址是否正确。`,
        state: await state().catch(() => ({ connections: [] })),
      });
    }
  });

  return { router };
}

export function mountConnectionCollection(app: Express, playground: Playground): void {
  app.use("/api/connections", createConnectionCollection(playground).router);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
