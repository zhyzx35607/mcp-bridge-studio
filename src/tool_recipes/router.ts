import express, { type Express, type Router } from "express";
import { ArtifactStore } from "../artifact_gallery/store.js";
import {
  RecipeStore,
  resolveRecipeArguments,
  resolveRecipeInputs,
  type NewToolRecipe,
  type ToolRecipe,
} from "./store.js";
import { RecipeDefinitionStore } from "./definition_store.js";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { ToolCallHistoryInput } from "../tool_call_history/store.js";

type ConnectionReference = { id?: string; name?: string } | undefined;
export type ToolRecipeCallLogger = (call: ToolCallHistoryInput) => void | Promise<void>;
type ToolRecipeClientResolver = (connection?: ConnectionReference) => Client | undefined;

export function createToolRecipesRouter(
  storageDirectory: string,
  getClient: ToolRecipeClientResolver,
  getConnection: () => ConnectionReference,
  artifacts = new ArtifactStore(),
  onToolCall?: ToolRecipeCallLogger,
): Router {
  const router = express.Router();
  const recipes = new RecipeStore(storageDirectory);

  router.get("/", async (_request, response) => {
    try {
      response.json({ recipes: await recipes.list() });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  router.post("/", async (request, response) => {
    const client = getClient();
    if (!client) {
      response.status(409).json({ error: "请先连接 MCP 服务器，再保存工具配方。" });
      return;
    }

    try {
      const input = request.body?.recipe;
      if (!isRecord(input)) throw new Error("工具配方必须是 JSON 对象。");
      if (typeof input.tool !== "string" || !input.tool.trim()) throw new Error("工具名称不能为空。");
      const { tools } = await client.listTools();
      if (!tools.some((tool) => tool.name === input.tool)) {
        response.status(400).json({ error: `当前连接的 MCP 服务器上没有工具“${input.tool}”。` });
        return;
      }

      const definition: NewToolRecipe = {
        name: input.name,
        tool: input.tool,
        argumentTemplate: input.argumentTemplate,
        variables: input.variables,
        connection: getConnection(),
      } as NewToolRecipe;
      response.status(201).json({ recipe: await recipes.create(definition) });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  router.post("/import", async (request, response) => {
    try {
      response.status(201).json({ recipe: await recipes.import(request.body?.recipe) });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  router.get("/:id/export", async (request, response) => {
    try {
      const recipe = await recipes.get(request.params.id);
      if (!recipe) {
        response.status(404).json({ error: "未找到此工具配方。" });
        return;
      }
      const exported = { ...recipe };
      delete exported.connection;
      delete exported.lastRun;
      response.set("Content-Type", "application/json; charset=utf-8");
      response.set("Content-Disposition", 'attachment; filename="tool-recipe.json"');
      response.json(exported);
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  router.post("/:id/replay", async (request, response) => {
    let recipe: ToolRecipe | undefined;
    let inputs: Record<string, unknown>;
    let argumentsObject: Record<string, unknown>;
    try {
      recipe = await recipes.get(request.params.id);
      if (!recipe) {
        response.status(404).json({ error: "未找到此工具配方。" });
        return;
      }
      inputs = resolveRecipeInputs(recipe, request.body?.inputs ?? {});
      argumentsObject = resolveRecipeArguments(recipe, inputs);
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
      return;
    }

    const executedAt = new Date().toISOString();
    const requestExample = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: recipe.tool, arguments: argumentsObject },
    };
    const connection = recipe.connection ?? getConnection();
    const client = getClient(recipe.connection);
    const start = process.hrtime.bigint();

    const recordFailedRun = async (error: string, durationMs: number): Promise<ToolRecipe | undefined> => {
      await logToolCall(onToolCall, {
        serverId: connection?.id ?? connection?.name ?? "current",
        serverName: connection?.name ?? connection?.id ?? "MCP 服务器",
        toolName: recipe!.tool,
        arguments: argumentsObject,
        error,
        durationMs,
        executedAt,
      });
      return recipes.recordRun(recipe!.id, {
        executedAt,
        inputs,
        arguments: argumentsObject,
        request: requestExample,
        status: "failed",
        error,
      });
    };

    if (!client) {
      const error = recipe.connection
        ? "此工具配方关联的 MCP 服务器当前未连接，请重新连接后重试。"
        : "请先连接 MCP 服务器，再运行工具配方。";
      const updated = await recordFailedRun(error, 0);
      response.status(409).json({
        success: false,
        message: error,
        error,
        ...(updated ? { recipe: updated } : {}),
        inputs,
        arguments: argumentsObject,
        request: requestExample,
        executedAt,
        durationMs: 0,
      });
      return;
    }

    let result: unknown;
    try {
      result = await client.callTool({ name: recipe.tool, arguments: argumentsObject });
    } catch (error) {
      const durationMs = Math.round(Number(process.hrtime.bigint() - start) / 1_000_000 * 100) / 100;
      const cause = errorMessage(error);
      const message = `工具调用失败：${cause}`;
      const updated = await recordFailedRun(message, durationMs);
      response.status(502).json({
        success: false,
        message,
        error: message,
        ...(updated ? { recipe: updated } : {}),
        inputs,
        arguments: argumentsObject,
        request: requestExample,
        executedAt,
        durationMs,
      });
      return;
    }

    const durationMs = Math.round(Number(process.hrtime.bigint() - start) / 1_000_000 * 100) / 100;
    const toolError = isRecord(result) && result.isError === true
      ? "MCP 工具返回了错误结果。"
      : undefined;
    await logToolCall(onToolCall, {
      serverId: connection?.id ?? connection?.name ?? "current",
      serverName: connection?.name ?? connection?.id ?? "MCP 服务器",
      toolName: recipe.tool,
      arguments: argumentsObject,
      result,
      ...(toolError ? { error: toolError } : {}),
      durationMs,
      executedAt,
    });
    const updated = await recipes.recordRun(recipe.id, {
      executedAt,
      inputs,
      arguments: argumentsObject,
      request: requestExample,
      result,
      status: toolError ? "failed" : "success",
      ...(toolError ? { error: toolError } : {}),
    });
    response.json({
      success: !toolError,
      message: toolError ?? "工具配方运行成功。",
      ...(toolError ? { error: toolError } : {}),
      recipe: updated,
      inputs,
      arguments: argumentsObject,
      request: requestExample,
      result,
      executedAt,
      durationMs,
      artifacts: artifacts.capture(recipe.tool, result),
    });
  });

  return router;
}

export function mountToolRecipes(
  app: Express,
  storageDirectory: string,
  getClient: ToolRecipeClientResolver,
  getConnection: () => ConnectionReference,
  artifacts = new ArtifactStore(),
  onToolCall?: ToolRecipeCallLogger,
): void {
  app.use("/api/recipes", createToolRecipesRouter(storageDirectory, getClient, getConnection, artifacts, onToolCall));
}

async function logToolCall(onToolCall: ToolRecipeCallLogger | undefined, call: ToolCallHistoryInput): Promise<void> {
  if (!onToolCall) return;
  try {
    await onToolCall(call);
  } catch (error) {
    console.error("Failed to save tool call history:", errorMessage(error));
  }
}

export function createRecipeDefinitionsRouter(storageDirectory: string): Router {
  const router = express.Router();
  const recipes = new RecipeDefinitionStore(storageDirectory);

  router.get("/", async (_request, response) => {
    try {
      response.json({ recipes: await recipes.list() });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  router.get("/:id", async (request, response) => {
    try {
      const recipe = await recipes.get(request.params.id);
      if (!recipe) {
        response.status(404).json({ error: "Tool recipe not found." });
        return;
      }
      response.json({ recipe });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  router.post("/", async (request, response) => {
    try {
      response.status(201).json({ recipe: await recipes.create(request.body?.recipe) });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  router.post("/import", async (request, response) => {
    try {
      response.status(201).json({ recipe: await recipes.import(request.body?.recipe) });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  router.get("/:id/export", async (request, response) => {
    try {
      const recipe = await recipes.get(request.params.id);
      if (!recipe) {
        response.status(404).json({ error: "Tool recipe not found." });
        return;
      }
      response.set("Content-Type", "application/json; charset=utf-8");
      response.set("Content-Disposition", 'attachment; filename="tool-recipe.json"');
      response.json(recipe);
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  router.put("/:id", async (request, response) => {
    try {
      const recipe = await recipes.update(request.params.id, request.body?.recipe);
      if (!recipe) {
        response.status(404).json({ error: "Tool recipe not found." });
        return;
      }
      response.json({ recipe });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  return router;
}

export function mountRecipeDefinitions(app: Express, storageDirectory: string): void {
  app.use("/api/tool-recipes", createRecipeDefinitionsRouter(storageDirectory));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+\(Unknown recipe input\)$/, "");
}
