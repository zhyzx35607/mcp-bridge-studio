import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export type ToolFavorite = {
  serverId: string;
  serverName: string;
  toolName: string;
  toolTitle?: string;
  description?: string;
  addedAt: string;
};

export type NewToolFavorite = Omit<ToolFavorite, "addedAt">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${label}不能为空。`);
  }
  return value.trim();
}

function requiredIdentifier(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${label}不能为空。`);
  }
  return value;
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${label}必须是字符串。`);
  return value.trim() || undefined;
}

function parseFavorite(value: unknown): ToolFavorite {
  if (!isRecord(value)) throw new Error("收藏项必须是 JSON 对象。");
  const toolTitle = optionalString(value.toolTitle, "工具标题");
  const description = optionalString(value.description, "工具说明");
  return {
    serverId: requiredIdentifier(value.serverId, "服务器标识"),
    serverName: requiredString(value.serverName, "服务器名称"),
    toolName: requiredIdentifier(value.toolName, "工具名称"),
    ...(toolTitle ? { toolTitle } : {}),
    ...(description ? { description } : {}),
    addedAt: requiredString(value.addedAt, "收藏时间"),
  };
}

function favoriteKey(favorite: Pick<ToolFavorite, "serverId" | "toolName">): string {
  return JSON.stringify([favorite.serverId, favorite.toolName]);
}

export class ToolFavoriteStore {
  private readonly filePath: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(storageDirectory: string) {
    this.filePath = path.join(storageDirectory, "tool-favorites.json");
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async read(): Promise<ToolFavorite[]> {
    try {
      const stored = JSON.parse(await readFile(this.filePath, "utf8")) as unknown;
      if (!Array.isArray(stored)) throw new Error("收藏数据必须是数组。");
      return stored.map(parseFavorite);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  private async write(favorites: ToolFavorite[]): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temporaryFile = `${this.filePath}.${randomUUID()}.tmp`;
    await writeFile(temporaryFile, `${JSON.stringify(favorites, null, 2)}\n`, { mode: 0o600 });
    await rename(temporaryFile, this.filePath);
  }

  list(): Promise<ToolFavorite[]> {
    return this.exclusive(async () => (await this.read()).map((favorite) => ({ ...favorite })));
  }

  add(input: NewToolFavorite): Promise<ToolFavorite> {
    return this.exclusive(async () => {
      const favorite = parseFavorite({ ...input, addedAt: new Date().toISOString() });
      const favorites = await this.read();
      const existingIndex = favorites.findIndex((item) => favoriteKey(item) === favoriteKey(favorite));
      if (existingIndex >= 0) {
        favorite.addedAt = favorites[existingIndex]!.addedAt;
        favorites[existingIndex] = favorite;
      } else {
        favorites.unshift(favorite);
      }
      await this.write(favorites);
      return { ...favorite };
    });
  }

  remove(serverId: string, toolName: string): Promise<boolean> {
    return this.exclusive(async () => {
      const favorites = await this.read();
      const remaining = favorites.filter((favorite) =>
        favorite.serverId !== serverId || favorite.toolName !== toolName,
      );
      if (remaining.length === favorites.length) return false;
      await this.write(remaining);
      return true;
    });
  }
}
