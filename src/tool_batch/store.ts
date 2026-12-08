import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export type ToolBatchRow = {
  index: number;
  arguments: Record<string, unknown>;
  status: "pending" | "success" | "failed";
  textResult?: string;
  error?: string;
  result?: unknown;
  durationMs?: number;
  executedAt?: string;
};

export type ToolBatch = {
  id: string;
  serverId: string;
  serverName: string;
  tool: string;
  toolTitle: string;
  confirmationRequired: boolean;
  createdAt: string;
  updatedAt: string;
  rows: ToolBatchRow[];
};

export type NewToolBatch = Pick<ToolBatch, "serverId" | "serverName" | "tool" | "toolTitle" | "confirmationRequired"> & {
  rows: Array<Record<string, unknown>>;
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export class ToolBatchStore {
  private readonly file: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(storageDirectory: string) {
    this.file = path.join(storageDirectory, "tool-batches.json");
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async read(): Promise<ToolBatch[]> {
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8")) as unknown;
      if (!Array.isArray(parsed)) throw new Error("本地保存的批次数据格式无效。");
      return parsed as ToolBatch[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  private async write(batches: ToolBatch[]): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporaryFile = `${this.file}.${randomUUID()}.tmp`;
    await writeFile(temporaryFile, `${JSON.stringify(batches, null, 2)}\n`, { mode: 0o600 });
    await rename(temporaryFile, this.file);
  }

  create(input: NewToolBatch): Promise<ToolBatch> {
    return this.exclusive(async () => {
      const now = new Date().toISOString();
      const batch: ToolBatch = {
        id: randomUUID(),
        serverId: input.serverId,
        serverName: input.serverName,
        tool: input.tool,
        toolTitle: input.toolTitle,
        confirmationRequired: input.confirmationRequired,
        createdAt: now,
        updatedAt: now,
        rows: input.rows.map((argumentsObject, index) => ({ index, arguments: clone(argumentsObject), status: "pending" })),
      };
      const batches = await this.read();
      batches.unshift(batch);
      await this.write(batches);
      return clone(batch);
    });
  }

  get(id: string): Promise<ToolBatch | undefined> {
    return this.exclusive(async () => {
      const batch = (await this.read()).find((candidate) => candidate.id === id);
      return batch ? clone(batch) : undefined;
    });
  }

  updateRow(id: string, index: number, update: Partial<ToolBatchRow>): Promise<ToolBatch | undefined> {
    return this.exclusive(async () => {
      const batches = await this.read();
      const batch = batches.find((candidate) => candidate.id === id);
      const row = batch?.rows.find((candidate) => candidate.index === index);
      if (!batch || !row) return undefined;
      if (update.status === "pending") {
        delete row.textResult;
        delete row.error;
        delete row.result;
        delete row.durationMs;
        delete row.executedAt;
      } else if (update.status === "success") {
        delete row.error;
      }
      Object.assign(row, clone(update));
      batch.updatedAt = new Date().toISOString();
      await this.write(batches);
      return clone(batch);
    });
  }

  updateArguments(id: string, updates: Array<{ index: number; arguments: Record<string, unknown> }>): Promise<ToolBatch | undefined> {
    return this.exclusive(async () => {
      const stored = await this.read();
      const batch = stored.find((candidate) => candidate.id === id);
      if (!batch) return undefined;
      const rows = updates.map(({ index }) => batch.rows.find((candidate) => candidate.index === index));
      if (rows.some((row) => !row)) return undefined;
      updates.forEach((update, offset) => {
        const row = rows[offset]!;
        row.arguments = clone(update.arguments);
        row.status = "pending";
        delete row.textResult;
        delete row.error;
        delete row.result;
        delete row.durationMs;
        delete row.executedAt;
      });
      batch.updatedAt = new Date().toISOString();
      await this.write(stored);
      return clone(batch);
    });
  }
}
