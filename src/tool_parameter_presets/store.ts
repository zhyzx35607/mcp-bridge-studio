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

export type ToolFormPresetMetadata = Pick<ToolFormPreset, "id" | "name">;
export type NewToolFormPreset = Pick<ToolFormPreset, "serverId" | "toolName" | "name" | "arguments">;
export type ToolFormInputSchema = Record<string, unknown>;
export type ToolFormInputSchemaResolver = (
  serverId: string,
  toolName: string,
) => ToolFormInputSchema | undefined | Promise<ToolFormInputSchema | undefined>;

const sensitiveNameParts = new Set([
  "auth", "authorization", "bearer", "cookie", "credential", "credentials", "key", "password", "passwd", "pwd",
  "secret", "session", "signature", "token",
]);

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

function isSensitiveName(name: string): boolean {
  const parts = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return parts.some((part) => sensitiveNameParts.has(part));
}

function isSensitiveSchema(schema: unknown): boolean {
  if (!isRecord(schema)) return false;
  return schema.writeOnly === true
    || schema.sensitive === true
    || schema["x-sensitive"] === true
    || schema["x-secret"] === true
    || (typeof schema.format === "string" && schema.format.toLowerCase() === "password");
}

function resolveLocalSchemaReference(rootSchema: ToolFormInputSchema, reference: unknown): unknown {
  if (reference === "#") return rootSchema;
  if (typeof reference !== "string" || !reference.startsWith("#/")) return undefined;
  let pointer: string;
  try {
    pointer = decodeURIComponent(reference.slice(2));
  } catch {
    return undefined;
  }
  let current: unknown = rootSchema;
  for (const encodedSegment of pointer.split("/")) {
    const segment = encodedSegment.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(current) && /^\d+$/.test(segment)) {
      current = current[Number(segment)];
    } else if (isRecord(current)) {
      current = current[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

function schemaVariants(
  schema: unknown,
  rootSchema: ToolFormInputSchema,
  seenReferences = new Set<string>(),
): Record<string, unknown>[] {
  if (!isRecord(schema)) return [];
  const variants = [schema];
  if (typeof schema.$ref === "string" && !seenReferences.has(schema.$ref)) {
    const referencedSchema = resolveLocalSchemaReference(rootSchema, schema.$ref);
    if (referencedSchema === undefined) {
      throw new Error("工具输入 schema 包含无法解析的引用，不能安全处理预设参数。");
    }
    const nextSeenReferences = new Set(seenReferences);
    nextSeenReferences.add(schema.$ref);
    variants.push(...schemaVariants(referencedSchema, rootSchema, nextSeenReferences));
  }
  for (const keyword of ["allOf", "anyOf", "oneOf"]) {
    if (Array.isArray(schema[keyword])) {
      for (const branch of schema[keyword]) {
        variants.push(...schemaVariants(branch, rootSchema, seenReferences));
      }
    }
  }
  return variants;
}

function sanitizeValue(
  value: unknown,
  schemas: unknown[],
  rootSchema: ToolFormInputSchema,
): { value: unknown; changed: boolean } {
  const variants = schemas.flatMap((schema) => schemaVariants(schema, rootSchema));
  if (Array.isArray(value)) {
    let changed = false;
    const sanitized = value.map((item, index) => {
      const childSchemas: unknown[] = [];
      for (const schema of variants) {
        const tupleSchemas = Array.isArray(schema.prefixItems) ? schema.prefixItems : [];
        const childSchema = tupleSchemas[index] ?? schema.items;
        if (childSchema !== undefined) childSchemas.push(childSchema);
      }
      const result = sanitizeValue(item, childSchemas, rootSchema);
      changed ||= result.changed;
      return result.value;
    });
    return { value: sanitized, changed };
  }

  if (!isRecord(value)) return { value, changed: false };
  let changed = false;
  const sanitized: Record<string, unknown> = {};
  for (const [name, child] of Object.entries(value)) {
    const childSchemas: unknown[] = [];
    for (const schema of variants) {
      const properties = isRecord(schema.properties) ? schema.properties : {};
      const childSchema = Object.hasOwn(properties, name) ? properties[name] : schema.additionalProperties;
      if (childSchema !== undefined) childSchemas.push(childSchema);
    }
    if (isSensitiveName(name) || childSchemas.some((childSchema) => schemaVariants(childSchema, rootSchema).some(isSensitiveSchema))) {
      changed = true;
      continue;
    }
    const result = sanitizeValue(child, childSchemas, rootSchema);
    changed ||= result.changed;
    sanitized[name] = result.value;
  }
  return { value: sanitized, changed };
}

export function sanitizeToolFormArguments(
  args: Record<string, unknown>,
  inputSchema?: ToolFormInputSchema,
): Record<string, unknown> {
  const result = sanitizeValue(args, inputSchema ? [inputSchema] : [], inputSchema ?? {});
  if (!isRecord(result.value)) throw new Error("预设参数必须是 JSON 对象。");
  return result.value;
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
      const presets = stored.map(parsePreset);
      let changed = false;
      for (const preset of presets) {
        const sanitized = sanitizeToolFormArguments(preset.arguments);
        if (JSON.stringify(sanitized) !== JSON.stringify(preset.arguments)) {
          preset.arguments = sanitized;
          changed = true;
        }
      }
      if (changed) await this.write(presets);
      return presets;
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

  list(serverId: string, toolName: string, inputSchema?: ToolFormInputSchema): Promise<ToolFormPreset[]> {
    return this.exclusive(async () => {
      const presets = await this.read();
      const matching = presets.filter((preset) => preset.serverId === serverId && preset.toolName === toolName);
      let changed = false;
      for (const preset of matching) {
        const sanitized = sanitizeToolFormArguments(preset.arguments, inputSchema);
        if (JSON.stringify(sanitized) !== JSON.stringify(preset.arguments)) {
          preset.arguments = sanitized;
          changed = true;
        }
      }
      if (changed) await this.write(presets);
      return matching.map(cloneJson);
    });
  }

  listMetadata(serverId: string, toolName: string): Promise<ToolFormPresetMetadata[]> {
    return this.exclusive(async () => (await this.read())
      .filter((preset) => preset.serverId === serverId && preset.toolName === toolName)
      .map(({ id, name }) => ({ id, name })));
  }

  listAll(resolveInputSchema?: ToolFormInputSchemaResolver): Promise<ToolFormPreset[]> {
    return this.exclusive(async () => {
      const presets = await this.read();
      const visiblePresets = presets.map(cloneJson);
      let changed = false;
      const schemas = new Map<string, Promise<ToolFormInputSchema | undefined>>();
      for (const [index, preset] of presets.entries()) {
        const visiblePreset = visiblePresets[index]!;
        if (!resolveInputSchema) {
          visiblePreset.arguments = {};
          continue;
        }

        const key = `${preset.serverId}\u0000${preset.toolName}`;
        if (!schemas.has(key)) {
          schemas.set(key, Promise.resolve()
            .then(() => resolveInputSchema(preset.serverId, preset.toolName))
            .catch(() => undefined));
        }
        const inputSchema = await schemas.get(key);
        if (!inputSchema) {
          visiblePreset.arguments = {};
          continue;
        }

        try {
          const sanitized = sanitizeToolFormArguments(preset.arguments, inputSchema);
          visiblePreset.arguments = sanitized;
          if (JSON.stringify(sanitized) !== JSON.stringify(preset.arguments)) {
            preset.arguments = sanitized;
            changed = true;
          }
        } catch {
          visiblePreset.arguments = {};
        }
      }
      if (changed) await this.write(presets);
      return visiblePresets;
    });
  }

  create(input: NewToolFormPreset, inputSchema?: ToolFormInputSchema): Promise<ToolFormPreset> {
    return this.exclusive(async () => {
      const serverId = requiredString(input.serverId, "服务器标识");
      const toolName = requiredString(input.toolName, "工具名称");
      const name = requiredString(input.name, "预设名称");
      if (!isRecord(input.arguments)) throw new Error("预设参数必须是 JSON 对象。");
      const argumentsValue = sanitizeToolFormArguments(input.arguments, inputSchema);
      const presets = await this.read();
      if (presets.some((preset) => preset.serverId === serverId && preset.toolName === toolName && preset.name === name)) {
        throw new Error("该工具已存在同名预设。");
      }
      const now = new Date().toISOString();
      const preset = parsePreset({
        id: randomUUID(), serverId, toolName, name,
        arguments: argumentsValue,
        createdAt: now,
        updatedAt: now,
      });
      presets.unshift(preset);
      await this.write(presets);
      return cloneJson(preset);
    });
  }

  rename(
    id: string,
    serverId: string,
    toolName: string,
    name: string,
    inputSchema?: ToolFormInputSchema,
  ): Promise<ToolFormPreset | undefined> {
    return this.exclusive(async () => {
      const presets = await this.read();
      const preset = presets.find((item) => item.id === id && item.serverId === serverId && item.toolName === toolName);
      if (!preset) return undefined;
      const renamed = requiredString(name, "预设名称");
      if (presets.some((item) => item.id !== id && item.serverId === serverId && item.toolName === toolName && item.name === renamed)) {
        throw new Error("该工具已存在同名预设。");
      }
      preset.arguments = sanitizeToolFormArguments(preset.arguments, inputSchema);
      preset.name = renamed;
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
