import express, { type Express, type Router } from "express";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { toCatalogTool } from "../tool_catalog/catalog.js";
import type { ToolCallHistoryStore } from "../tool_call_history/store.js";

type GetClientForServer = (serverId: string) => Client | undefined;
type GetServerName = (serverId: string) => string | undefined;
type GetToolDefinitions = (serverId: string) => unknown[] | undefined | Promise<unknown[] | undefined>;

export function createToolFormsRouter(
  getClientForServer: GetClientForServer,
  getServerName: GetServerName,
  history: ToolCallHistoryStore,
  getToolDefinitions?: GetToolDefinitions,
): Router {
  const router = express.Router();

  router.get("/:serverId/:toolName/last-arguments", async (request, response) => {
    const { serverId, toolName } = request.params;
    try {
      const [call] = await history.list({ serverId, toolName });
      response.json({
        arguments: call?.arguments ?? {},
        ...(call ? { executedAt: call.executedAt } : {}),
      });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  router.get("/:serverId/:toolName", async (request, response) => {
    const { serverId, toolName } = request.params;
    const client = getClientForServer(serverId);
    if (!client && !getToolDefinitions) {
      response.status(404).json({ error: "目标 MCP 服务器当前未连接。" });
      return;
    }

    try {
      const tools = client
        ? (await client.listTools()).tools
        : await getToolDefinitions?.(serverId);
      if (!tools) {
        response.status(404).json({ error: "目标 MCP 服务器当前未连接。" });
        return;
      }
      const definition = tools.find((candidate) => isRecord(candidate) && candidate.name === toolName);
      if (!definition) {
        response.status(404).json({ error: "该工具已不在目标服务器的工具列表中。" });
        return;
      }

      const tool = isRecord(definition) ? definition : {};
      const server = getServerName(serverId)?.trim() || client?.getServerVersion()?.name || serverId;
      response.json({
        tool: toCatalogTool(definition, serverId, server),
        title: (typeof tool.title === "string" ? tool.title.trim() : "")
          || (isRecord(tool.annotations) && typeof tool.annotations.title === "string" ? tool.annotations.title.trim() : "")
          || String(tool.name),
        confirmationRequired: isRecord(tool.annotations) && (
          tool.annotations.destructiveHint === true || tool.annotations.readOnlyHint === false
        ),
      });
    } catch (error) {
      response.status(502).json({ error: errorMessage(error) });
    }
  });

  return router;
}

export function mountToolForms(
  app: Express,
  getClientForServer: GetClientForServer,
  getServerName: GetServerName,
  history: ToolCallHistoryStore,
  getToolDefinitions?: GetToolDefinitions,
): void {
  app.use("/api/tool-forms", createToolFormsRouter(getClientForServer, getServerName, history, getToolDefinitions));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
