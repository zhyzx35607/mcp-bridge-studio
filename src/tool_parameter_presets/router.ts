import type { Express } from "express";
import { ToolFormPresetStore } from "./store.js";

function queryString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function mountToolFormPresets(app: Express, storageDirectory: string): void {
  const presets = new ToolFormPresetStore(storageDirectory);

  app.get("/api/tool-form-presets", async (request, response) => {
    const serverId = queryString(request.query.serverId);
    const toolName = queryString(request.query.toolName);
    if ((serverId && !toolName) || (!serverId && toolName)) {
      response.status(400).json({ error: "查询预设需要提供服务器标识和工具名称。" });
      return;
    }
    try {
      response.json({ presets: serverId && toolName
        ? await presets.list(serverId, toolName)
        : await presets.listAll() });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/tool-form-presets", async (request, response) => {
    try {
      response.status(201).json({ preset: await presets.create(request.body) });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  app.patch("/api/tool-form-presets/:id", async (request, response) => {
    const serverId = queryString(request.body?.serverId);
    const toolName = queryString(request.body?.toolName);
    if (!serverId || !toolName) {
      response.status(400).json({ error: "重命名预设需要提供服务器标识和工具名称。" });
      return;
    }
    const hasName = request.body?.name !== undefined;
    const hasArguments = isRecord(request.body)
      && Object.prototype.hasOwnProperty.call(request.body, "arguments");
    if (!hasName && !hasArguments) {
      response.status(400).json({ error: "更新预设需要提供名称或参数。" });
      return;
    }
    if (hasArguments && !isRecord(request.body.arguments)) {
      response.status(400).json({ error: "预设参数必须是 JSON 对象。" });
      return;
    }
    try {
      const changes: { name?: string; arguments?: Record<string, unknown> } = {};
      if (hasName) changes.name = request.body.name;
      if (hasArguments) changes.arguments = request.body.arguments;
      const preset = await presets.update(request.params.id, serverId, toolName, changes);
      if (!preset) {
        response.status(404).json({ error: "没有找到这条工具参数预设。" });
        return;
      }
      response.json({ preset });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  app.delete("/api/tool-form-presets/:id", async (request, response) => {
    const serverId = queryString(request.body?.serverId);
    const toolName = queryString(request.body?.toolName);
    if (!serverId || !toolName) {
      response.status(400).json({ error: "删除预设需要提供服务器标识和工具名称。" });
      return;
    }
    try {
      response.json({ removed: await presets.remove(request.params.id, serverId, toolName) });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });
}
