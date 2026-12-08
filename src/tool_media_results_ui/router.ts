import express, { type Express, type Router } from "express";
import type { ToolMediaResultStore } from "../tool_media_results/store.js";

export function createToolMediaResultRouter(store: ToolMediaResultStore): Router {
  const router = express.Router();

  router.get("/:id/:format", (request, response) => {
    const format = request.params.format;
    if (format !== "preview" && format !== "download") {
      response.status(404).json({ error: "媒体内容不存在。" });
      return;
    }

    const media = store.get(request.params.id);
    if (!media) {
      response.status(404).json({ error: "媒体内容不存在。" });
      return;
    }

    response.set("Content-Length", String(media.sizeBytes));
    response.set("Cache-Control", "private, no-store");
    response.set("X-Content-Type-Options", "nosniff");
    response.set("Content-Security-Policy", "sandbox");
    if (format === "download") {
      response.attachment(media.name);
    } else {
      response.set("Content-Disposition", "inline");
    }
    response.set("Content-Type", media.mimeType);
    response.send(media.bytes);
  });

  return router;
}

export function mountToolMediaResults(app: Express, store: ToolMediaResultStore): void {
  app.use("/api/tool-media-results", createToolMediaResultRouter(store));
}
