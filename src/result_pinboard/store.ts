import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ToolCallHistoryEntry } from "../tool_call_history/store.js";

export type PinnedToolCall = {
  id: string;
  call: ToolCallHistoryEntry;
  summary: string;
  pinnedAt: string;
};

type StoredPinboard = { pins: PinnedToolCall[] };

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function summarize(call: ToolCallHistoryEntry): string {
  const result = call.result;
  let summary: string | undefined;
  if (isRecord(result) && Array.isArray(result.content)) {
    summary = result.content
      .filter(isRecord)
      .map((item) => item.text)
      .filter((text): text is string => typeof text === "string" && text.trim().length > 0)
      .join("\n");
  }
  if (!summary && isRecord(result) && result.structuredContent !== undefined) {
    summary = JSON.stringify(result.structuredContent);
  }
  if (!summary && call.error) summary = call.error;
  if (!summary && result !== undefined) summary = typeof result === "string" ? result : JSON.stringify(result);
  if (!summary) summary = "工具调用没有返回内容。";
  const compact = summary.replace(/\s+/g, " ").trim();
  return compact.length > 240 ? `${compact.slice(0, 237)}…` : compact;
}

export class ResultPinboardStore {
  private readonly filePath: string;
  private pins: PinnedToolCall[] = [];
  private loaded?: Promise<void>;
  private writes: Promise<void> = Promise.resolve();

  constructor(storageDirectory = path.resolve(process.cwd(), ".tmp")) {
    this.filePath = path.join(storageDirectory, "result-pinboard.json");
  }

  async list(): Promise<PinnedToolCall[]> {
    await this.load();
    return this.pins.map(cloneJson);
  }

  async get(id: string): Promise<PinnedToolCall | undefined> {
    await this.load();
    const pin = this.pins.find((entry) => entry.id === id);
    return pin ? cloneJson(pin) : undefined;
  }

  async pin(call: ToolCallHistoryEntry): Promise<PinnedToolCall> {
    await this.load();
    const existing = this.pins.find((entry) => entry.id === call.id);
    if (existing) return cloneJson(existing);
    const pin: PinnedToolCall = {
      id: call.id,
      call: cloneJson(call),
      summary: summarize(call),
      pinnedAt: new Date().toISOString(),
    };
    this.pins.unshift(pin);
    await this.persist();
    return cloneJson(pin);
  }

  async unpin(id: string): Promise<boolean> {
    await this.load();
    const index = this.pins.findIndex((entry) => entry.id === id);
    if (index < 0) return false;
    this.pins.splice(index, 1);
    await this.persist();
    return true;
  }

  private async load(): Promise<void> {
    if (!this.loaded) {
      this.loaded = (async () => {
        try {
          const parsed = JSON.parse(await readFile(this.filePath, "utf8")) as StoredPinboard;
          this.pins = Array.isArray(parsed.pins) ? parsed.pins : [];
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
      const temporaryFile = `${this.filePath}.${randomUUID()}.tmp`;
      await writeFile(temporaryFile, `${JSON.stringify({ pins: this.pins }, null, 2)}\n`, { mode: 0o600 });
      await rename(temporaryFile, this.filePath);
    });
    await this.writes;
  }
}
