import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

export type ToolCallHistoryEntry = {
  id: string;
  serverId: string;
  serverName: string;
  toolName: string;
  arguments: Record<string, unknown>;
  result?: unknown;
  error?: string;
  durationMs: number;
  executedAt: string;
};

export type ToolCallHistoryInput = Omit<ToolCallHistoryEntry, "id" | "executedAt"> & {
  executedAt?: string;
};

export type ToolCallHistoryFilter = {
  serverId?: string;
  toolName?: string;
  from?: string;
  to?: string;
  q?: string;
};

type StoredHistory = { calls: ToolCallHistoryEntry[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export class ToolCallHistoryStore {
  private readonly filePath: string;
  private calls: ToolCallHistoryEntry[] = [];
  private loaded?: Promise<void>;
  private writes: Promise<void> = Promise.resolve();

  constructor(storageDirectory = path.resolve(process.cwd(), ".tmp")) {
    this.filePath = path.join(storageDirectory, "tool-call-history.json");
  }

  async record(input: ToolCallHistoryInput): Promise<ToolCallHistoryEntry> {
    await this.load();
    if (!input.serverId || !input.toolName || !isRecord(input.arguments)) {
      throw new Error("工具调用记录需要服务器、工具名称和 JSON 对象参数。");
    }
    const entry: ToolCallHistoryEntry = {
      id: randomUUID(),
      serverId: input.serverId,
      serverName: input.serverName || input.serverId,
      toolName: input.toolName,
      arguments: cloneJson(input.arguments),
      ...(input.result !== undefined ? { result: cloneJson(input.result) } : {}),
      ...(input.error ? { error: input.error } : {}),
      durationMs: Math.round(input.durationMs * 100) / 100,
      executedAt: input.executedAt ?? new Date().toISOString(),
    };
    this.calls.unshift(entry);
    await this.persist();
    return cloneJson(entry);
  }

  async list(filter: ToolCallHistoryFilter = {}): Promise<ToolCallHistoryEntry[]> {
    await this.load();
    const from = filter.from ? Date.parse(filter.from) : Number.NEGATIVE_INFINITY;
    const to = filter.to ? Date.parse(filter.to) : Number.POSITIVE_INFINITY;
    const query = filter.q?.trim().toLocaleLowerCase();
    return this.calls.filter((call) => {
      const time = Date.parse(call.executedAt);
      return (!filter.serverId || call.serverId === filter.serverId)
        && (!filter.toolName || call.toolName === filter.toolName)
        && (!filter.from || time >= from)
        && (!filter.to || time <= to)
        && (!query || `${call.toolName} ${call.serverName} ${JSON.stringify(call.arguments)} ${JSON.stringify(call.result ?? "")} ${call.error ?? ""}`.toLocaleLowerCase().includes(query));
    }).map(cloneJson);
  }

  async get(id: string): Promise<ToolCallHistoryEntry | undefined> {
    await this.load();
    const call = this.calls.find((entry) => entry.id === id);
    return call ? cloneJson(call) : undefined;
  }

  private async load(): Promise<void> {
    if (!this.loaded) {
      this.loaded = (async () => {
        try {
          const parsed = JSON.parse(await readFile(this.filePath, "utf8")) as StoredHistory;
          this.calls = Array.isArray(parsed.calls) ? parsed.calls : [];
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      })();
    }
    await this.loaded;
  }

  private async persist(): Promise<void> {
    this.writes = this.writes.catch(() => undefined).then(async () => {
      await mkdir(path.dirname(this.filePath), { recursive: true });
      await writeFile(this.filePath, `${JSON.stringify({ calls: this.calls }, null, 2)}\n`, { mode: 0o600 });
    });
    await this.writes;
  }
}
