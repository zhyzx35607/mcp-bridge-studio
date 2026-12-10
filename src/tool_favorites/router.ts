import type { Express } from "express";
import { ToolFavoriteStore } from "./store.js";

export function mountToolFavorites(app: Express, storageDirectory: string): void {
  const favorites = new ToolFavoriteStore(storageDirectory);

  app.get("/api/tool-favorites", async (_request, response) => {
    try {
      response.json({ favorites: await favorites.list() });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/tool-favorites", async (request, response) => {
    try {
      response.status(201).json({ favorite: await favorites.add(request.body?.favorite) });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  app.delete("/api/tool-favorites", async (request, response) => {
    const serverId = request.body?.serverId;
    const toolName = request.body?.toolName;
    if (typeof serverId !== "string" || !serverId.trim() ||
        typeof toolName !== "string" || !toolName.trim()) {
      response.status(400).json({ error: "取消收藏需要提供服务器标识和工具名称。" });
      return;
    }
    try {
      response.json({ removed: await favorites.remove(serverId, toolName) });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
