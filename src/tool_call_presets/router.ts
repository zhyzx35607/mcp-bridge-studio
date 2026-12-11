import type { Express } from "express";
import {
  resolveToolCallPresetArguments,
  ToolCallPresetStore,
  type NewToolCallPreset,
  type ToolCallPresetRun,
  type UpdateToolCallPreset,
} from "./store.js";

export type ToolCallPresetExecution = ToolCallPresetRun & {
  result: unknown;
  durationMs: number;
};

export type ExecuteToolCallPreset = (input: {
  serverId: string;
  toolName: string;
  arguments: Record<string, unknown>;
}) => Promise<ToolCallPresetExecution>;

function queryString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function mountToolCallPresets(
  app: Express,
  storageDirectory: string,
  execute?: ExecuteToolCallPreset,
): ToolCallPresetStore {
  const presets = new ToolCallPresetStore(storageDirectory);

  app.get("/api/tool-call-presets", async (request, response) => {
    const serverId = queryString(request.query.serverId);
    const toolName = queryString(request.query.toolName);
    try {
      response.json({ presets: await presets.list(serverId, toolName) });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  app.get("/api/tool-call-presets/:id", async (request, response) => {
    try {
      const preset = await presets.get(request.params.id);
      if (!preset) {
        response.status(404).json({ error: "没有找到这条工具调用模板。" });
        return;
      }
      response.json({ preset });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/tool-call-presets", async (request, response) => {
    try {
      response.status(201).json({ preset: await presets.create(request.body as NewToolCallPreset) });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  app.patch("/api/tool-call-presets/:id", async (request, response) => {
    try {
      const preset = await presets.update(request.params.id, request.body as UpdateToolCallPreset);
      if (!preset) {
        response.status(404).json({ error: "没有找到这条工具调用模板。" });
        return;
      }
      response.json({ preset });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/tool-call-presets/:id/duplicate", async (request, response) => {
    const name = request.body?.name;
    if (name !== undefined && typeof name !== "string") {
      response.status(400).json({ error: "副本名称必须是文本。" });
      return;
    }
    try {
      const preset = await presets.duplicate(request.params.id, name);
      if (!preset) {
        response.status(404).json({ error: "没有找到要复制的工具调用模板。" });
        return;
      }
      response.status(201).json({ preset });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  app.delete("/api/tool-call-presets/:id", async (request, response) => {
    try {
      response.json({ removed: await presets.remove(request.params.id) });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/tool-call-presets/:id/run", async (request, response) => {
    if (!execute) {
      response.status(503).json({ error: "工具调用模板执行器尚未连接。" });
      return;
    }
    const variables = request.body?.variables;
    if (variables !== undefined && !isRecord(variables)) {
      response.status(400).json({ error: "变量值必须是 JSON 对象。" });
      return;
    }
    try {
      const preset = await presets.get(request.params.id);
      if (!preset) {
        response.status(404).json({ error: "没有找到这条工具调用模板。" });
        return;
      }
      const args = resolveToolCallPresetArguments(preset, variables ?? {});
      const execution = await execute({ serverId: preset.serverId, toolName: preset.toolName, arguments: args });
      const lastRun: ToolCallPresetRun = {
        historyCallId: execution.historyCallId,
        status: execution.status,
        executedAt: execution.executedAt,
      };
      const updatedPreset = await presets.recordRun(preset.id, lastRun);
      response.json({
        preset: updatedPreset ?? preset,
        arguments: args,
        result: execution.result,
        historyCallId: execution.historyCallId,
        status: execution.status,
        executedAt: execution.executedAt,
        durationMs: execution.durationMs,
      });
    } catch (error) {
      const message = errorMessage(error);
      response.status(message.startsWith("请填写变量") || message.includes("变量「") ? 400 : 502)
        .json({ error: message });
    }
  });

  return presets;
}
