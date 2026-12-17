import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export type RecipeVariable = {
  name: string;
  exampleValue: unknown;
};

export type ToolRecipeRun = {
  executedAt: string;
  inputs?: Record<string, unknown>;
  arguments: Record<string, unknown>;
  request: unknown;
  result?: unknown;
  status?: "success" | "failed";
  error?: string;
};

export type ToolRecipe = {
  schemaVersion: 1;
  id: string;
  name: string;
  tool: string;
  argumentTemplate: Record<string, unknown>;
  variables: RecipeVariable[];
  connection?: { id?: string; name?: string };
  createdAt: string;
  updatedAt: string;
  lastRun?: ToolRecipeRun;
};

export type NewToolRecipe = {
  name: string;
  tool: string;
  argumentTemplate: Record<string, unknown>;
  variables: RecipeVariable[];
  connection?: { id?: string; name?: string };
};

const variableMarker = "$variable";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneJson<T>(value: T, label: string): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    throw new Error(`${label} 只能包含 JSON 值。`);
  }
}

function validateName(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label}不能为空。`);
  }
  return value.trim();
}

function collectVariables(value: unknown, references: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectVariables(item, references);
    return;
  }
  if (!isRecord(value)) return;

  if (Object.keys(value).length === 1 && typeof value[variableMarker] === "string") {
    references.add(value[variableMarker] as string);
    return;
  }
  for (const item of Object.values(value)) collectVariables(item, references);
}

function validateArguments(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${label} must be a JSON object.`);
  return cloneJson(value, label);
}

export function validateToolRecipe(value: unknown): ToolRecipe {
  if (!isRecord(value)) throw new Error("工具配方必须是 JSON 对象。");
  if (value.schemaVersion !== 1) throw new Error("不支持此工具配方版本。");

  const variablesValue = value.variables;
  if (!Array.isArray(variablesValue)) throw new Error("工具配方变量必须是数组。");
  const variables = variablesValue.map((item) => {
    if (!isRecord(item) || !("exampleValue" in item)) {
      throw new Error("每个配方变量都必须包含名称和示例值。");
    }
    return {
      name: validateName(item.name, "变量名称"),
      exampleValue: cloneJson(item.exampleValue, "变量示例值"),
    };
  });
  const variableNames = new Set<string>();
  for (const variable of variables) {
    if (variableNames.has(variable.name)) throw new Error(`配方变量“${variable.name}”重复。`);
    variableNames.add(variable.name);
  }

  const argumentTemplate = validateArguments(value.argumentTemplate, "配方参数模板");
  const references = new Set<string>();
  collectVariables(argumentTemplate, references);
  for (const reference of references) {
    if (!variableNames.has(reference)) throw new Error(`配方引用了未声明的变量“${reference}”。`);
  }
  for (const variable of variableNames) {
    if (!references.has(variable)) throw new Error(`配方变量“${variable}”未在参数模板中使用。`);
  }

  let connection: ToolRecipe["connection"];
  if (value.connection !== undefined) {
    if (!isRecord(value.connection)) throw new Error("配方连接信息必须是 JSON 对象。");
    connection = {};
    if (value.connection.id !== undefined) connection.id = validateName(value.connection.id, "连接标识");
    if (value.connection.name !== undefined) connection.name = validateName(value.connection.name, "连接名称");
  }

  let lastRun: ToolRecipeRun | undefined;
  if (value.lastRun !== undefined) {
    if (!isRecord(value.lastRun) || !isRecord(value.lastRun.arguments)) {
      throw new Error("配方上次运行记录必须包含参数对象。");
    }
    if (value.lastRun.inputs !== undefined && !isRecord(value.lastRun.inputs)) {
      throw new Error("上次运行输入必须是 JSON 对象。");
    }
    lastRun = {
      executedAt: validateName(value.lastRun.executedAt, "上次运行时间"),
      ...(value.lastRun.inputs !== undefined
        ? { inputs: cloneJson(value.lastRun.inputs, "上次运行输入") }
        : {}),
      arguments: cloneJson(value.lastRun.arguments, "上次运行参数"),
      request: cloneJson(value.lastRun.request, "上次运行请求"),
      ...(Object.hasOwn(value.lastRun, "result")
        ? { result: cloneJson(value.lastRun.result, "上次运行结果") }
        : {}),
      ...(value.lastRun.status === "success" || value.lastRun.status === "failed"
        ? { status: value.lastRun.status }
        : {}),
      ...(typeof value.lastRun.error === "string" && value.lastRun.error.trim()
        ? { error: value.lastRun.error }
        : {}),
    };
  }

  const recipe: ToolRecipe = {
    schemaVersion: 1,
    id: validateName(value.id, "配方标识"),
    name: validateName(value.name, "配方名称"),
    tool: validateName(value.tool, "工具名称"),
    argumentTemplate,
    variables,
    createdAt: validateName(value.createdAt, "配方创建时间"),
    updatedAt: validateName(value.updatedAt, "配方更新时间"),
    ...(connection ? { connection } : {}),
    ...(lastRun ? { lastRun } : {}),
  };
  return recipe;
}

export function createToolRecipe(input: NewToolRecipe): ToolRecipe {
  const now = new Date().toISOString();
  return validateToolRecipe({
    schemaVersion: 1,
    id: randomUUID(),
    ...input,
    createdAt: now,
    updatedAt: now,
  });
}

function substitute(value: unknown, variables: Record<string, unknown>): unknown {
  if (Array.isArray(value)) return value.map((item) => substitute(item, variables));
  if (!isRecord(value)) return value;
  if (Object.keys(value).length === 1 && typeof value[variableMarker] === "string") {
    return cloneJson(variables[value[variableMarker] as string], "Recipe input");
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substitute(item, variables)]));
}

export function resolveRecipeArguments(
  recipeValue: ToolRecipe | unknown,
  suppliedInputs: unknown = {},
): Record<string, unknown> {
  const recipe = validateToolRecipe(recipeValue);
  const values = resolveRecipeInputValues(recipe, suppliedInputs);
  return substitute(recipe.argumentTemplate, values) as Record<string, unknown>;
}

export function resolveRecipeInputs(
  recipeValue: ToolRecipe | unknown,
  suppliedInputs: unknown = {},
): Record<string, unknown> {
  return resolveRecipeInputValues(validateToolRecipe(recipeValue), suppliedInputs);
}

function resolveRecipeInputValues(
  recipe: ToolRecipe,
  suppliedInputs: unknown,
): Record<string, unknown> {
  if (!isRecord(suppliedInputs)) throw new Error("配方输入必须是 JSON 对象。");

  const declared = new Set(recipe.variables.map((variable) => variable.name));
  for (const name of Object.keys(suppliedInputs)) {
    if (!declared.has(name)) throw new Error(`未知的配方输入“${name}”。 (Unknown recipe input)`);
  }

  return Object.fromEntries(recipe.variables.map((variable) => [
    variable.name,
    Object.prototype.hasOwnProperty.call(suppliedInputs, variable.name)
      ? cloneJson(suppliedInputs[variable.name], `配方输入“${variable.name}”`)
      : variable.exampleValue,
  ]));
}

export class RecipeStore {
  private readonly file: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(storageDirectory: string) {
    this.file = path.join(storageDirectory, "tool-recipes.json");
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async read(): Promise<ToolRecipe[]> {
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8")) as unknown;
      if (!Array.isArray(parsed)) throw new Error("已保存的工具配方数据必须是数组。");
      return parsed.map(validateToolRecipe);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  private async write(recipes: ToolRecipe[]): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporaryFile = `${this.file}.${randomUUID()}.tmp`;
    await writeFile(temporaryFile, `${JSON.stringify(recipes, null, 2)}\n`, { mode: 0o600 });
    await rename(temporaryFile, this.file);
  }

  list(): Promise<ToolRecipe[]> {
    return this.exclusive(async () => (await this.read())
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .map((recipe) => cloneJson(recipe, "Recipe")));
  }

  get(id: string): Promise<ToolRecipe | undefined> {
    return this.exclusive(async () => {
      const recipe = (await this.read()).find((item) => item.id === id);
      return recipe ? cloneJson(recipe, "Recipe") : undefined;
    });
  }

  create(input: NewToolRecipe): Promise<ToolRecipe> {
    return this.exclusive(async () => {
      const recipe = createToolRecipe(input);
      const recipes = await this.read();
      recipes.unshift(recipe);
      await this.write(recipes);
      return cloneJson(recipe, "Recipe");
    });
  }

  import(value: unknown): Promise<ToolRecipe> {
    return this.exclusive(async () => {
      const imported = validateToolRecipe(value);
      delete imported.connection;
      delete imported.lastRun;
      const recipes = await this.read();
      if (recipes.some((recipe) => recipe.id === imported.id)) {
        imported.id = randomUUID();
        imported.createdAt = new Date().toISOString();
        imported.updatedAt = imported.createdAt;
      }
      recipes.unshift(imported);
      await this.write(recipes);
      return cloneJson(imported, "Recipe");
    });
  }

  recordRun(id: string, runValue: unknown): Promise<ToolRecipe | undefined> {
    return this.exclusive(async () => {
      const recipes = await this.read();
      const index = recipes.findIndex((recipe) => recipe.id === id);
      if (index < 0) return undefined;
      const run = validateToolRecipe({ ...recipes[index], lastRun: runValue }).lastRun!;
      recipes[index] = { ...recipes[index]!, lastRun: run, updatedAt: new Date().toISOString() };
      await this.write(recipes);
      return cloneJson(recipes[index], "Recipe");
    });
  }

}
