import type { Express } from "express";
import type { ToolCallHistoryStore } from "../tool_call_history/store.js";
import { ResultPinboardStore } from "./store.js";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function mountResultPinboard(app: Express, store: ResultPinboardStore, history: ToolCallHistoryStore): void {
  app.get("/api/result-pinboard", async (_request, response) => {
    try {
      response.json({ pins: await store.list() });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/result-pinboard/:callId", async (request, response) => {
    try {
      const call = await history.get(request.params.callId);
      if (!call) {
        response.status(404).json({ error: "没有找到这条工具调用结果。" });
        return;
      }
      response.status(201).json({ pin: await store.pin(call) });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  app.delete("/api/result-pinboard/:callId", async (request, response) => {
    try {
      if (!await store.unpin(request.params.callId)) {
        response.status(404).json({ error: "这条结果没有固定在工作台。" });
        return;
      }
      response.status(204).end();
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });
}
