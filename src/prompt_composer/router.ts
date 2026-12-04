import express, { type Express, type Router } from "express";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

export function createPromptComposerRouter(getClient: () => Client | undefined): Router {
  const router = express.Router();

  router.post("/:name/get", async (request, response) => {
    const client = getClient();
    if (!client) {
      response.status(409).json({ error: "Connect an MCP server before getting a prompt." });
      return;
    }

    const supplied = request.body?.arguments;
    if (supplied !== undefined && (typeof supplied !== "object" || supplied === null || Array.isArray(supplied))) {
      response.status(400).json({ error: "arguments must be a JSON object" });
      return;
    }

    try {
      const result = await client.getPrompt({
        name: request.params.name,
        ...(supplied ? { arguments: supplied as Record<string, string> } : {}),
      });
      response.json({ result });
    } catch (error) {
      response.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  return router;
}

export function mountPromptComposer(app: Express, getClient: () => Client | undefined): void {
  app.use("/api/prompts", createPromptComposerRouter(getClient));
}
