import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { normalizeCatalogTool, type ToolCatalogTool } from "./diff.js";

export type ToolCatalogSnapshot = {
  id: string;
  createdAt: string;
  serverId: string;
  serverName: string;
  tools: ToolCatalogTool[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label}不能为空。`);
  return value.trim();
}

function parseSnapshot(value: unknown): ToolCatalogSnapshot {
  if (!isRecord(value) || !Array.isArray(value.tools)) throw new Error("工具清单快照格式无效。");
  const serverId = requiredString(value.serverId, "服务器标识");
  const tools = value.tools.map(normalizeCatalogTool);
  if (new Set(tools.map((tool) => tool.name)).size !== tools.length) {
    throw new Error("工具清单快照中存在重复的工具名称。");
  }
  return {
    id: requiredString(value.id, "快照标识"),
    createdAt: requiredString(value.createdAt, "快照时间"),
    serverId,
    serverName: requiredString(value.serverName, "服务器名称"),
    tools,
  };
}

export class ToolCatalogSnapshotStore {
  private readonly filePath: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(storageDirectory: string) {
    this.filePath = path.join(storageDirectory, "tool-catalog-diff-snapshots.json");
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async read(): Promise<ToolCatalogSnapshot[]> {
    try {
      const stored = JSON.parse(await readFile(this.filePath, "utf8")) as unknown;
      if (!Array.isArray(stored)) throw new Error("工具清单快照文件格式无效。");
      return stored.map(parseSnapshot);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  private async write(snapshots: ToolCatalogSnapshot[]): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temporaryFile = `${this.filePath}.${randomUUID()}.tmp`;
    await writeFile(temporaryFile, `${JSON.stringify(snapshots, null, 2)}\n`, { mode: 0o600 });
    await rename(temporaryFile, this.filePath);
  }

  list(serverId?: string): Promise<ToolCatalogSnapshot[]> {
    return this.exclusive(async () => (await this.read())
      .filter((snapshot) => serverId === undefined || snapshot.serverId === serverId)
      .map((snapshot) => structuredClone(snapshot)));
  }

  get(snapshotId: string): Promise<ToolCatalogSnapshot | null> {
    return this.exclusive(async () => {
      const snapshot = (await this.read()).find((entry) => entry.id === snapshotId);
      return snapshot ? structuredClone(snapshot) : null;
    });
  }

  save(serverIdValue: string, serverNameValue: string, toolValues: readonly unknown[]): Promise<ToolCatalogSnapshot> {
    return this.exclusive(async () => {
      const serverId = requiredString(serverIdValue, "服务器标识");
      const serverName = requiredString(serverNameValue, "服务器名称");
      const tools = toolValues.map(normalizeCatalogTool);
      if (new Set(tools.map((tool) => tool.name)).size !== tools.length) {
        throw new Error("工具清单中存在重复的工具名称，无法保存快照。");
      }
      const snapshot: ToolCatalogSnapshot = {
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        serverId,
        serverName,
        tools,
      };
      const snapshots = await this.read();
      await this.write([snapshot, ...snapshots]);
      return structuredClone(snapshot);
    });
  }
}
