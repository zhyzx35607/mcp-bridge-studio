import express, { type Express, type Router } from "express";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";

export function createResourceReader(getClient: () => Client | undefined): Router {
  const router = express.Router();

  router.post("/read", async (request, response) => {
    const client = getClient();
    if (!client) {
      response.status(409).json({ error: "请先连接 MCP 服务器，再读取资源。" });
      return;
    }
    const uri = request.body?.uri;
    if (typeof uri !== "string" || !uri) {
      response.status(400).json({ error: "uri 必须是非空字符串。" });
      return;
    }
    const start = process.hrtime.bigint();
    try {
      const result = await client.readResource({ uri });
      const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
      response.json({ result, durationMs: Math.round(durationMs * 100) / 100 });
    } catch (error) {
      const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
      response.status(502).json({ error: errorMessage(error), durationMs: Math.round(durationMs * 100) / 100 });
    }
  });

  return router;
}

export function mountResourceReader(app: Express, getClient: () => Client | undefined): void {
  app.use("/api/resource-reader", createResourceReader(getClient));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
