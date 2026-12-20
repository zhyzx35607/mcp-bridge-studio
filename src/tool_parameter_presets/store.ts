import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export type ToolFormPreset = {
  id: string;
  serverId: string;
  toolName: string;
  name: string;
  arguments: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type NewToolFormPreset = Pick<ToolFormPreset, "serverId" | "toolName" | "name" | "arguments">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label}不能为空。`);
  return value.trim();
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function parsePreset(value: unknown): ToolFormPreset {
  if (!isRecord(value)) throw new Error("预设必须是 JSON 对象。");
  if (!isRecord(value.arguments)) throw new Error("预设参数必须是 JSON 对象。");
  return {
    id: requiredString(value.id, "预设标识"),
    serverId: requiredString(value.serverId, "服务器标识"),
    toolName: requiredString(value.toolName, "工具名称"),
    name: requiredString(value.name, "预设名称"),
    arguments: cloneJson(value.arguments),
    createdAt: requiredString(value.createdAt, "创建时间"),
    updatedAt: requiredString(value.updatedAt, "更新时间"),
  };
}

export class ToolFormPresetStore {
  private readonly filePath: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(storageDirectory: string) {
    this.filePath = path.join(storageDirectory, "tool-form-presets.json");
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async read(): Promise<ToolFormPreset[]> {
    try {
      const stored = JSON.parse(await readFile(this.filePath, "utf8")) as unknown;
      if (!Array.isArray(stored)) throw new Error("预设数据必须是数组。");
      return stored.map(parsePreset);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  private async write(presets: ToolFormPreset[]): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temporaryFile = `${this.filePath}.${randomUUID()}.tmp`;
    await writeFile(temporaryFile, `${JSON.stringify(presets, null, 2)}\n`, { mode: 0o600 });
    await rename(temporaryFile, this.filePath);
  }

  list(serverId: string, toolName: string): Promise<ToolFormPreset[]> {
    return this.exclusive(async () => (await this.read())
      .filter((preset) => preset.serverId === serverId && preset.toolName === toolName)
      .map(cloneJson));
  }

  listAll(): Promise<ToolFormPreset[]> {
    return this.exclusive(async () => (await this.read()).map(cloneJson));
  }

  create(input: NewToolFormPreset): Promise<ToolFormPreset> {
    return this.exclusive(async () => {
      const serverId = requiredString(input.serverId, "服务器标识");
      const toolName = requiredString(input.toolName, "工具名称");
      const name = requiredString(input.name, "预设名称");
      if (!isRecord(input.arguments)) throw new Error("预设参数必须是 JSON 对象。");
      const presets = await this.read();
      if (presets.some((preset) => preset.serverId === serverId && preset.toolName === toolName && preset.name === name)) {
        throw new Error("该工具已存在同名预设。");
      }
      const now = new Date().toISOString();
      const preset = parsePreset({
        id: randomUUID(), serverId, toolName, name,
        arguments: input.arguments,
        createdAt: now,
        updatedAt: now,
      });
      presets.unshift(preset);
      await this.write(presets);
      return cloneJson(preset);
    });
  }

  rename(id: string, serverId: string, toolName: string, name: string): Promise<ToolFormPreset | undefined> {
    return this.update(id, serverId, toolName, { name });
  }

  updateArguments(
    id: string,
    serverId: string,
    toolName: string,
    argumentsValue: Record<string, unknown>,
  ): Promise<ToolFormPreset | undefined> {
    return this.update(id, serverId, toolName, { arguments: argumentsValue });
  }

  update(
    id: string,
    serverId: string,
    toolName: string,
    changes: Partial<Pick<ToolFormPreset, "name" | "arguments">>,
  ): Promise<ToolFormPreset | undefined> {
    return this.exclusive(async () => {
      const presets = await this.read();
      const preset = presets.find((item) => item.id === id && item.serverId === serverId && item.toolName === toolName);
      if (!preset) return undefined;
      const hasName = Object.prototype.hasOwnProperty.call(changes, "name");
      const hasArguments = Object.prototype.hasOwnProperty.call(changes, "arguments");
      if (!hasName && !hasArguments) throw new Error("更新预设需要提供名称或参数。");
      if (hasName) {
        const renamed = requiredString(changes.name, "预设名称");
        if (presets.some((item) => item.id !== id && item.serverId === serverId && item.toolName === toolName && item.name === renamed)) {
          throw new Error("该工具已存在同名预设。");
        }
        preset.name = renamed;
      }
      if (hasArguments) {
        if (!isRecord(changes.arguments)) throw new Error("预设参数必须是 JSON 对象。");
        preset.arguments = cloneJson(changes.arguments);
      }
      preset.updatedAt = new Date().toISOString();
      await this.write(presets);
      return cloneJson(preset);
    });
  }

  remove(id: string, serverId: string, toolName: string): Promise<boolean> {
    return this.exclusive(async () => {
      const presets = await this.read();
      const remaining = presets.filter((preset) =>
        preset.id !== id || preset.serverId !== serverId || preset.toolName !== toolName,
      );
      if (remaining.length === presets.length) return false;
      await this.write(remaining);
      return true;
    });
  }
}
