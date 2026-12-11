import express, { type Express, type Router } from "express";
import { compareToolCatalogs } from "./diff.js";
import { ToolCatalogSnapshotStore } from "./store.js";

export type ToolCatalogDiffConnection = {
  id: string;
  name: string;
  listTools: () => Promise<unknown[]>;
};

export function mountToolCatalogDiff(app: Express, storageDirectory: string, getConnection: (serverId: string) => ToolCatalogDiffConnection | undefined): Router {
  const router = express.Router();
  const store = new ToolCatalogSnapshotStore(storageDirectory);

  router.get("/snapshots", async (request, response) => {
    try {
      const serverId = typeof request.query.serverId === "string" ? request.query.serverId : undefined;
      response.json({ snapshots: await store.list(serverId) });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  router.post("/snapshots", async (request, response) => {
    const serverId = request.body?.serverId;
    if (typeof serverId !== "string" || !serverId) {
      response.status(400).json({ error: "serverId 必须是已连接的服务器标识。" });
      return;
    }
    const connection = getConnection(serverId);
    if (!connection) {
      response.status(409).json({ error: "请先连接要保存快照的 MCP 服务器。" });
      return;
    }
    try {
      const snapshot = await store.save(connection.id, connection.name, await connection.listTools());
      response.json({ snapshot });
    } catch (error) {
      response.status(502).json({ error: `读取工具清单或保存快照失败：${errorMessage(error)}` });
    }
  });

  router.get("/snapshots/:snapshotId/diff", async (request, response) => {
    try {
      const snapshot = await store.get(request.params.snapshotId);
      if (!snapshot) {
        response.status(404).json({ error: "找不到指定的工具清单快照。" });
        return;
      }
      const connection = getConnection(snapshot.serverId);
      if (!connection) {
        response.status(409).json({ error: "请先重新连接该快照对应的 MCP 服务器，再查看差异。" });
        return;
      }
      const currentTools = await connection.listTools();
      response.json({ snapshot, diff: compareToolCatalogs(snapshot.tools, currentTools) });
    } catch (error) {
      response.status(502).json({ error: `读取当前工具清单或比较快照失败：${errorMessage(error)}` });
    }
  });

  app.use("/api/tool-catalog", router);
  return router;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
