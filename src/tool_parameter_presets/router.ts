import type { Express } from "express";
import { ToolFormPresetStore, type ToolFormInputSchemaResolver } from "./store.js";

function queryString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function requiredInputSchema(
  resolveInputSchema: ToolFormInputSchemaResolver | undefined,
  serverId: string,
  toolName: string,
) {
  if (!resolveInputSchema) throw new Error("无法验证工具参数 schema，不能安全处理预设参数。");
  const inputSchema = await resolveInputSchema(serverId, toolName);
  if (!inputSchema) throw new Error("无法读取工具输入 schema，不能安全处理预设参数。");
  return inputSchema;
}

export function mountToolFormPresets(
  app: Express,
  storageDirectory: string,
  resolveInputSchema?: ToolFormInputSchemaResolver,
): void {
  const presets = new ToolFormPresetStore(storageDirectory);

  app.get("/api/tool-form-presets", async (request, response) => {
    const serverId = queryString(request.query.serverId);
    const toolName = queryString(request.query.toolName);
    if ((serverId && !toolName) || (!serverId && toolName)) {
      response.status(400).json({ error: "查询预设需要提供服务器标识和工具名称。" });
      return;
    }
    try {
      if (serverId && toolName) {
        const inputSchema = resolveInputSchema
          ? await resolveInputSchema(serverId, toolName)
          : undefined;
        response.json({ presets: inputSchema
          ? await presets.list(serverId, toolName, inputSchema)
          : await presets.listMetadata(serverId, toolName) });
        return;
      }
      response.json({ presets: await presets.listAll(resolveInputSchema) });
    } catch (error) {
      response.status(503).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/tool-form-presets", async (request, response) => {
    try {
      const serverId = queryString(request.body?.serverId);
      const toolName = queryString(request.body?.toolName);
      const inputSchema = serverId && toolName
        ? await requiredInputSchema(resolveInputSchema, serverId, toolName)
        : undefined;
      if (!serverId || !toolName) throw new Error("保存预设需要提供服务器标识和工具名称。");
      response.status(201).json({ preset: await presets.create(request.body, inputSchema) });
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
    try {
      const inputSchema = await requiredInputSchema(resolveInputSchema, serverId, toolName);
      const preset = await presets.rename(request.params.id, serverId, toolName, request.body?.name, inputSchema);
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
