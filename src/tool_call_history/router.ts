import type { Express } from "express";
import { ToolCallHistoryStore } from "./store.js";

function queryValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function mountToolCallHistory(app: Express, store: ToolCallHistoryStore): void {
  app.get("/api/tool-call-history", async (request, response) => {
    try {
      const calls = await store.list({
        serverId: queryValue(request.query.serverId),
        toolName: queryValue(request.query.toolName),
        from: queryValue(request.query.from),
        to: queryValue(request.query.to),
        q: queryValue(request.query.q),
      });
      response.json({ calls });
    } catch (error) {
      response.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get("/api/tool-call-history/:id", async (request, response) => {
    try {
      const call = await store.get(request.params.id);
      if (!call) {
        response.status(404).json({ error: "没有找到这条工具调用记录。" });
        return;
      }
      response.json({ call });
    } catch (error) {
      response.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });
}
