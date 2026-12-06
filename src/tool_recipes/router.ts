import express, { type Express, type Router } from "express";
import { ArtifactStore } from "../artifact_gallery/store.js";
import { RecipeStore, resolveRecipeArguments, type NewToolRecipe, type ToolRecipe } from "./store.js";
import { RecipeDefinitionStore } from "./definition_store.js";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

type ConnectionReference = { id?: string; name?: string } | undefined;

export function createToolRecipesRouter(
  storageDirectory: string,
  getClient: () => Client | undefined,
  getConnection: () => ConnectionReference,
  artifacts = new ArtifactStore(),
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
      response.status(409).json({ error: "Connect an MCP server before saving a tool recipe." });
      return;
    }

    try {
      const input = request.body?.recipe;
      if (!isRecord(input)) throw new Error("recipe must be a JSON object.");
      if (typeof input.tool !== "string" || !input.tool.trim()) throw new Error("recipe.tool must be a non-empty string.");
      const { tools } = await client.listTools();
      if (!tools.some((tool) => tool.name === input.tool)) {
        response.status(400).json({ error: `Tool "${input.tool}" is not available on the connected server.` });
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

  router.post("/:id/replay", async (request, response) => {
    let recipe: ToolRecipe | undefined;
    let argumentsObject: Record<string, unknown>;
    try {
      recipe = await recipes.get(request.params.id);
      if (!recipe) {
        response.status(404).json({ error: "Tool recipe not found." });
        return;
      }
      argumentsObject = resolveRecipeArguments(recipe, request.body?.inputs ?? {});
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
      return;
    }

    const client = getClient();
    if (!client) {
      response.status(409).json({ error: "Connect an MCP server before replaying a tool recipe." });
      return;
    }

    const executedAt = new Date().toISOString();
    const requestExample = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: recipe.tool, arguments: argumentsObject },
    };
    const start = process.hrtime.bigint();
    try {
      const result = await client.callTool({ name: recipe.tool, arguments: argumentsObject });
      const durationMs = Math.round(Number(process.hrtime.bigint() - start) / 1_000_000 * 100) / 100;
      const updated = await recipes.recordRun(recipe.id, {
        executedAt,
        arguments: argumentsObject,
        request: requestExample,
        result,
      });
      response.json({
        recipe: updated,
        arguments: argumentsObject,
        request: requestExample,
        result,
        executedAt,
        durationMs,
        artifacts: artifacts.capture(recipe.tool, result),
      });
    } catch (error) {
      const durationMs = Math.round(Number(process.hrtime.bigint() - start) / 1_000_000 * 100) / 100;
      response.status(502).json({ error: errorMessage(error), request: requestExample, durationMs });
    }
  });

  return router;
}

export function mountToolRecipes(
  app: Express,
  storageDirectory: string,
  getClient: () => Client | undefined,
  getConnection: () => ConnectionReference,
  artifacts = new ArtifactStore(),
): void {
  app.use("/api/recipes", createToolRecipesRouter(storageDirectory, getClient, getConnection, artifacts));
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
  return error instanceof Error ? error.message : String(error);
}
