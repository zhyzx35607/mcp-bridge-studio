import express, { type Express, type Router } from "express";
import { compareToolCatalogs, normalizeCatalogTool } from "./diff.js";
import { ToolCatalogSnapshotStore } from "./store.js";

export type ToolCatalogDiffConnection = {
  id: string;
  name: string;
  listTools: () => Promise<unknown[]>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function mountToolCatalogDiff(app: Express, storageDirectory: string, getConnection: (serverId: string) => ToolCatalogDiffConnection | undefined): Router {
  const router = express.Router();
  const store = new ToolCatalogSnapshotStore(storageDirectory);

  router.get("/schema-compare", async (request, response) => {
    const leftServerId = typeof request.query.leftServerId === "string" ? request.query.leftServerId : "";
    const rightServerId = typeof request.query.rightServerId === "string" ? request.query.rightServerId : "";
    const toolName = typeof request.query.toolName === "string" ? request.query.toolName : "";
    if (!leftServerId.trim() || !rightServerId.trim() || !toolName.trim()) {
      response.status(400).json({ error: "leftServerId、rightServerId 和 toolName 都是必填参数。" });
      return;
    }
    if (leftServerId === rightServerId) {
      response.status(400).json({ error: "请选择两个不同的 MCP 服务器进行比较。" });
      return;
    }
    const leftConnection = getConnection(leftServerId);
    const rightConnection = getConnection(rightServerId);
    if (!leftConnection || !rightConnection) {
      const side = !leftConnection ? "左侧" : "右侧";
      response.status(409).json({ error: `请先连接${side}要比较的 MCP 服务器。` });
      return;
    }
    try {
      const [leftTools, rightTools] = await Promise.all([
        leftConnection.listTools(),
        rightConnection.listTools(),
      ]);
      const findTool = (tools: readonly unknown[]) => {
        const value = tools.find((tool) => isRecord(tool) && tool.name === toolName);
        return value === undefined ? null : normalizeCatalogTool(value);
      };
      const leftTool = findTool(leftTools);
      const rightTool = findTool(rightTools);
      const status = leftTool && rightTool
        ? "matched"
        : leftTool ? "left_only" : rightTool ? "right_only" : "not_found";
      response.json({
        leftServer: { id: leftConnection.id, name: leftConnection.name },
        rightServer: { id: rightConnection.id, name: rightConnection.name },
        toolName,
        status,
        leftTool,
        rightTool,
        diff: compareToolCatalogs(leftTool ? [leftTool] : [], rightTool ? [rightTool] : []),
      });
    } catch (error) {
      response.status(502).json({ error: `读取服务器工具清单或比较 Schema 失败：${errorMessage(error)}` });
    }
  });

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
