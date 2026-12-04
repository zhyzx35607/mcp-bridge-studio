import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export type RecipeVariable = {
  name: string;
  exampleValue: unknown;
};

export type ToolRecipeRun = {
  executedAt: string;
  arguments: Record<string, unknown>;
  request: unknown;
  result: unknown;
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
    throw new Error(`${label} must contain only JSON values.`);
  }
}

function validateName(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} must be a non-empty string.`);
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
  if (!isRecord(value)) throw new Error("Recipe must be a JSON object.");
  if (value.schemaVersion !== 1) throw new Error("Unsupported recipe schemaVersion.");

  const variablesValue = value.variables;
  if (!Array.isArray(variablesValue)) throw new Error("Recipe variables must be an array.");
  const variables = variablesValue.map((item) => {
    if (!isRecord(item) || !("exampleValue" in item)) {
      throw new Error("Each recipe variable needs a name and exampleValue.");
    }
    return {
      name: validateName(item.name, "Variable name"),
      exampleValue: cloneJson(item.exampleValue, "Variable exampleValue"),
    };
  });
  const variableNames = new Set<string>();
  for (const variable of variables) {
    if (variableNames.has(variable.name)) throw new Error(`Duplicate recipe variable "${variable.name}".`);
    variableNames.add(variable.name);
  }

  const argumentTemplate = validateArguments(value.argumentTemplate, "Recipe argumentTemplate");
  const references = new Set<string>();
  collectVariables(argumentTemplate, references);
  for (const reference of references) {
    if (!variableNames.has(reference)) throw new Error(`Recipe references unknown variable "${reference}".`);
  }
  for (const variable of variableNames) {
    if (!references.has(variable)) throw new Error(`Recipe variable "${variable}" is not used in argumentTemplate.`);
  }

  let connection: ToolRecipe["connection"];
  if (value.connection !== undefined) {
    if (!isRecord(value.connection)) throw new Error("Recipe connection must be a JSON object.");
    connection = {};
    if (value.connection.id !== undefined) connection.id = validateName(value.connection.id, "Connection id");
    if (value.connection.name !== undefined) connection.name = validateName(value.connection.name, "Connection name");
  }

  let lastRun: ToolRecipeRun | undefined;
  if (value.lastRun !== undefined) {
    if (!isRecord(value.lastRun) || !isRecord(value.lastRun.arguments)) {
      throw new Error("Recipe lastRun must include an arguments object.");
    }
    lastRun = {
      executedAt: validateName(value.lastRun.executedAt, "Last run timestamp"),
      arguments: cloneJson(value.lastRun.arguments, "Last run arguments"),
      request: cloneJson(value.lastRun.request, "Last run request"),
      result: cloneJson(value.lastRun.result, "Last run result"),
    };
  }

  const recipe: ToolRecipe = {
    schemaVersion: 1,
    id: validateName(value.id, "Recipe id"),
    name: validateName(value.name, "Recipe name"),
    tool: validateName(value.tool, "Tool name"),
    argumentTemplate,
    variables,
    createdAt: validateName(value.createdAt, "Recipe createdAt"),
    updatedAt: validateName(value.updatedAt, "Recipe updatedAt"),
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
  if (!isRecord(suppliedInputs)) throw new Error("Recipe inputs must be a JSON object.");

  const declared = new Set(recipe.variables.map((variable) => variable.name));
  for (const name of Object.keys(suppliedInputs)) {
    if (!declared.has(name)) throw new Error(`Unknown recipe input "${name}".`);
  }

  const values = Object.fromEntries(recipe.variables.map((variable) => [
    variable.name,
    Object.prototype.hasOwnProperty.call(suppliedInputs, variable.name)
      ? cloneJson(suppliedInputs[variable.name], `Recipe input "${variable.name}"`)
      : variable.exampleValue,
  ]));
  return substitute(recipe.argumentTemplate, values) as Record<string, unknown>;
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
      if (!Array.isArray(parsed)) throw new Error("Stored recipes must be an array.");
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
