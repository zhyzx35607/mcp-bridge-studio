import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export type ToolCallPresetVariable = {
  name: string;
  label: string;
  required: boolean;
  defaultValue?: unknown;
};

export type ToolCallPreset = {
  id: string;
  serverId: string;
  toolName: string;
  name: string;
  arguments: Record<string, unknown>;
  variables: ToolCallPresetVariable[];
  createdAt: string;
  updatedAt: string;
  lastRun?: ToolCallPresetRun;
};

export type ToolCallPresetRun = {
  historyCallId: string;
  status: "success" | "failed";
  executedAt: string;
};

export type NewToolCallPreset = Pick<ToolCallPreset, "serverId" | "toolName" | "name" | "arguments"> & {
  variables?: ToolCallPresetVariable[];
};

export type UpdateToolCallPreset = Partial<NewToolCallPreset>;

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

function variablesFromArguments(args: Record<string, unknown>): ToolCallPresetVariable[] {
  const names = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      for (const match of value.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) {
        names.add(match[1]!);
      }
    } else if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (isRecord(value)) {
      Object.values(value).forEach(visit);
    }
  };
  visit(args);
  return [...names].sort().map((name) => ({ name, label: name, required: true }));
}

function referencedVariables(args: Record<string, unknown>): Set<string> {
  const names = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      for (const match of value.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) names.add(match[1]!);
    } else if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (isRecord(value)) {
      Object.values(value).forEach(visit);
    }
  };
  visit(args);
  return names;
}

function parseVariables(value: unknown, args: Record<string, unknown>): ToolCallPresetVariable[] {
  if (value === undefined) return variablesFromArguments(args);
  if (!Array.isArray(value)) throw new Error("模板变量必须是数组。");
  const seen = new Set<string>();
  return value.map((item) => {
    if (!isRecord(item)) throw new Error("模板变量必须是 JSON 对象。");
    const name = requiredString(item.name, "变量名称");
    if (!/^[\w.-]+$/.test(name)) throw new Error("变量名称只能包含字母、数字、下划线、点和连字符。");
    if (seen.has(name)) throw new Error(`变量「${name}」重复。`);
    seen.add(name);
    return {
      name,
      label: typeof item.label === "string" && item.label.trim() ? item.label.trim() : name,
      required: item.required !== false,
      ...(Object.hasOwn(item, "defaultValue") ? { defaultValue: cloneJson(item.defaultValue) } : {}),
    };
  });
}

function parsePreset(value: unknown): ToolCallPreset {
  if (!isRecord(value)) throw new Error("工具调用模板必须是 JSON 对象。");
  if (!isRecord(value.arguments)) throw new Error("模板参数必须是 JSON 对象。");
  const args = cloneJson(value.arguments);
  return {
    id: requiredString(value.id, "模板标识"),
    serverId: requiredString(value.serverId, "服务器标识"),
    toolName: requiredString(value.toolName, "工具名称"),
    name: requiredString(value.name, "模板名称"),
    arguments: args,
    variables: parseVariables(value.variables, args),
    createdAt: requiredString(value.createdAt, "创建时间"),
    updatedAt: requiredString(value.updatedAt, "更新时间"),
    ...(isRecord(value.lastRun) && typeof value.lastRun.historyCallId === "string"
      && (value.lastRun.status === "success" || value.lastRun.status === "failed")
      && typeof value.lastRun.executedAt === "string"
      ? { lastRun: {
        historyCallId: value.lastRun.historyCallId,
        status: value.lastRun.status,
        executedAt: value.lastRun.executedAt,
      } }
      : {}),
  };
}

export class ToolCallPresetStore {
  private readonly filePath: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(storageDirectory: string) {
    this.filePath = path.join(storageDirectory, "tool-call-presets.json");
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async read(): Promise<ToolCallPreset[]> {
    try {
      const stored = JSON.parse(await readFile(this.filePath, "utf8")) as unknown;
      if (!Array.isArray(stored)) throw new Error("模板数据必须是数组。");
      return stored.map(parsePreset);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  private async write(presets: ToolCallPreset[]): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temporaryFile = `${this.filePath}.${randomUUID()}.tmp`;
    await writeFile(temporaryFile, `${JSON.stringify(presets, null, 2)}\n`, { mode: 0o600 });
    await rename(temporaryFile, this.filePath);
  }

  list(serverId?: string, toolName?: string): Promise<ToolCallPreset[]> {
    return this.exclusive(async () => (await this.read())
      .filter((preset) => (!serverId || preset.serverId === serverId) && (!toolName || preset.toolName === toolName))
      .map(cloneJson));
  }

  get(id: string): Promise<ToolCallPreset | undefined> {
    return this.exclusive(async () => {
      const preset = (await this.read()).find((item) => item.id === id);
      return preset ? cloneJson(preset) : undefined;
    });
  }

  create(input: NewToolCallPreset): Promise<ToolCallPreset> {
    return this.exclusive(async () => {
      const preset = this.makePreset(input);
      const presets = await this.read();
      this.assertUniqueName(presets, preset);
      presets.unshift(preset);
      await this.write(presets);
      return cloneJson(preset);
    });
  }

  update(id: string, input: UpdateToolCallPreset): Promise<ToolCallPreset | undefined> {
    return this.exclusive(async () => {
      const presets = await this.read();
      const index = presets.findIndex((item) => item.id === id);
      if (index < 0) return undefined;
      const current = presets[index]!;
      const merged = this.makePreset({
        serverId: input.serverId ?? current.serverId,
        toolName: input.toolName ?? current.toolName,
        name: input.name ?? current.name,
        arguments: input.arguments ?? current.arguments,
        variables: input.variables ?? (input.arguments ? undefined : current.variables),
      }, current.id, current.createdAt);
      if (current.lastRun) merged.lastRun = current.lastRun;
      this.assertUniqueName(presets.filter((item) => item.id !== id), merged);
      presets[index] = merged;
      await this.write(presets);
      return cloneJson(merged);
    });
  }

  duplicate(id: string, name?: string): Promise<ToolCallPreset | undefined> {
    return this.exclusive(async () => {
      const presets = await this.read();
      const source = presets.find((item) => item.id === id);
      if (!source) return undefined;
      const duplicate = this.makePreset({
        serverId: source.serverId,
        toolName: source.toolName,
        name: name?.trim() || `${source.name}（副本）`,
        arguments: source.arguments,
        variables: source.variables,
      });
      this.assertUniqueName(presets, duplicate);
      presets.unshift(duplicate);
      await this.write(presets);
      return cloneJson(duplicate);
    });
  }

  remove(id: string): Promise<boolean> {
    return this.exclusive(async () => {
      const presets = await this.read();
      const remaining = presets.filter((preset) => preset.id !== id);
      if (remaining.length === presets.length) return false;
      await this.write(remaining);
      return true;
    });
  }

  recordRun(id: string, run: ToolCallPresetRun): Promise<ToolCallPreset | undefined> {
    return this.exclusive(async () => {
      const presets = await this.read();
      const preset = presets.find((item) => item.id === id);
      if (!preset) return undefined;
      preset.lastRun = {
        historyCallId: requiredString(run.historyCallId, "调用历史标识"),
        status: run.status === "failed" ? "failed" : "success",
        executedAt: requiredString(run.executedAt, "执行时间"),
      };
      preset.updatedAt = new Date().toISOString();
      await this.write(presets);
      return cloneJson(preset);
    });
  }

  private makePreset(input: NewToolCallPreset, id: string = randomUUID(), createdAt = new Date().toISOString()): ToolCallPreset {
    if (!isRecord(input.arguments)) throw new Error("模板参数必须是 JSON 对象。");
    const args = cloneJson(input.arguments);
    const variables = parseVariables(input.variables, args);
    const names = new Set(variables.map(({ name }) => name));
    const missing = [...referencedVariables(args)].filter((name) => !names.has(name));
    if (missing.length) throw new Error(`模板引用了未定义变量：${missing.map((name) => `「${name}」`).join("、")}。`);
    const now = new Date().toISOString();
    return parsePreset({
      id,
      serverId: requiredString(input.serverId, "服务器标识"),
      toolName: requiredString(input.toolName, "工具名称"),
      name: requiredString(input.name, "模板名称"),
      arguments: args,
      variables,
      createdAt,
      updatedAt: now,
    });
  }

  private assertUniqueName(presets: ToolCallPreset[], candidate: ToolCallPreset): void {
    if (presets.some((item) => item.serverId === candidate.serverId
      && item.toolName === candidate.toolName && item.name === candidate.name)) {
      throw new Error("该工具已存在同名调用模板。");
    }
  }
}

export function resolveToolCallPresetArguments(
  preset: Pick<ToolCallPreset, "arguments" | "variables">,
  supplied: Record<string, unknown>,
): Record<string, unknown> {
  const declared = new Map(preset.variables.map((variable) => [variable.name, variable]));
  const values: Record<string, unknown> = {};
  for (const variable of preset.variables) {
    const suppliedValue = Object.hasOwn(supplied, variable.name) ? supplied[variable.name] : variable.defaultValue;
    if ((suppliedValue === undefined || suppliedValue === "") && variable.required) {
      throw new Error(`请填写变量「${variable.label}」。`);
    }
    values[variable.name] = suppliedValue === undefined ? null : suppliedValue;
  }
  for (const key of Object.keys(supplied)) {
    if (!declared.has(key)) throw new Error(`模板没有定义变量「${key}」。`);
  }

  const visit = (value: unknown): unknown => {
    if (typeof value === "string") {
      const exact = /^\{\{\s*([\w.-]+)\s*\}\}$/.exec(value);
      if (exact) {
        const name = exact[1]!;
        if (!declared.has(name)) throw new Error(`模板引用了未定义变量「${name}」。`);
        return cloneJson(values[name]);
      }
      return value.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_match, name: string) => {
        if (!declared.has(name)) throw new Error(`模板引用了未定义变量「${name}」。`);
        const resolved = values[name];
        if (resolved === undefined || resolved === null) return "";
        return typeof resolved === "string" ? resolved : JSON.stringify(resolved);
      });
    }
    if (Array.isArray(value)) return value.map(visit);
    if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]));
    return value;
  };
  const result = visit(preset.arguments);
  if (!isRecord(result)) throw new Error("解析后的模板参数必须是 JSON 对象。");
  return result;
}
