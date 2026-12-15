import express, { type Express, type Router } from "express";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { ConnectionProfile } from "../connection_playground/router.js";
import {
  generateMcpClientConfig,
  type McpClientConfigFormat,
} from "./generator.js";

type ConnectedClient = {
  profile: ConnectionProfile;
  client: Client;
};

type Playground = {
  getProfiles: () => Promise<ConnectionProfile[]>;
  getConnectedClients: () => ConnectedClient[];
};

export function createMcpClientConfigRouter(playground: Playground): Router {
  const router = express.Router();

  router.get("/:id/client-config", async (request, response) => {
    let profile: ConnectionProfile | undefined;
    try {
      profile = (await playground.getProfiles()).find(({ id }) => id === request.params.id);
    } catch (error) {
      response.status(500).json({ error: `读取已保存连接失败：${errorMessage(error)}` });
      return;
    }

    if (!profile) {
      response.status(404).json({ error: "找不到这个已保存的连接。" });
      return;
    }

    const connected = playground.getConnectedClients().find(({ profile: connectedProfile }) => connectedProfile.id === profile!.id);
    if (!connected) {
      response.status(409).json({ error: "该连接尚未连接，请先连接 MCP 服务器后再生成客户端配置。" });
      return;
    }

    const capabilities = connected.client.getServerCapabilities?.();
    if (!capabilities?.tools) {
      response.status(501).json({ error: "当前 MCP 服务器未声明工具能力（tools），无法确认服务可用性。" });
      return;
    }
    if (typeof connected.client.listTools !== "function") {
      response.status(501).json({ error: "当前 MCP 客户端不支持读取工具列表，无法确认服务可用性。" });
      return;
    }

    try {
      await connected.client.listTools();
    } catch (error) {
      response.status(502).json({ error: `当前 MCP 服务不可用，无法读取工具列表：${errorMessage(error)}` });
      return;
    }

    const format = parseFormat(request.query.format);
    if (!format) {
      response.status(400).json({ error: "配置格式不受支持；请选择 mcpServers 或 servers。" });
      return;
    }

    try {
      const generated = generateMcpClientConfig(profile, {
        format,
        connected: true,
        serviceAvailable: true,
      });
      response
        .set("Cache-Control", "no-store")
        .json({
          connectionId: profile.id,
          config: generated.config,
          preview: generated.json,
          hints: generated.hints,
        });
    } catch (error) {
      response.status(422).json({ error: `无法生成客户端配置：${errorMessage(error)}` });
    }
  });

  return router;
}

export function mountMcpClientConfig(app: Express, playground: Playground): void {
  app.use("/api/connections", createMcpClientConfigRouter(playground));
}

function parseFormat(value: unknown): McpClientConfigFormat | undefined {
  if (value === undefined) return "mcpServers";
  return value === "mcpServers" || value === "servers" ? value : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
