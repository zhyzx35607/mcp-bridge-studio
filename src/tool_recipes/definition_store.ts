import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { validateRunnableRecipe, type RecipeDefinition } from "./recipe.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cloneRecipe(recipe: RecipeDefinition): RecipeDefinition {
  return JSON.parse(JSON.stringify(recipe)) as RecipeDefinition;
}

export class RecipeDefinitionStore {
  private readonly file: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(storageDirectory: string) {
    this.file = path.join(storageDirectory, "two-step-tool-recipes.json");
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async read(): Promise<RecipeDefinition[]> {
    try {
      const value = JSON.parse(await readFile(this.file, "utf8")) as unknown;
      if (!Array.isArray(value)) throw new Error("Stored tool recipes must be an array.");
      return value.map(validateRunnableRecipe);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  private async write(recipes: RecipeDefinition[]): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporaryFile = `${this.file}.${randomUUID()}.tmp`;
    await writeFile(temporaryFile, `${JSON.stringify(recipes, null, 2)}\n`, { mode: 0o600 });
    await rename(temporaryFile, this.file);
  }

  list(): Promise<RecipeDefinition[]> {
    return this.exclusive(async () => (await this.read()).map(cloneRecipe));
  }

  get(id: string): Promise<RecipeDefinition | undefined> {
    return this.exclusive(async () => {
      const recipe = (await this.read()).find((item) => item.id === id);
      return recipe ? cloneRecipe(recipe) : undefined;
    });
  }

  create(value: unknown): Promise<RecipeDefinition> {
    return this.exclusive(async () => {
      const candidate = isRecord(value) && typeof value.id !== "string"
        ? { ...value, id: randomUUID() }
        : value;
      const recipe = validateRunnableRecipe(candidate);
      const recipes = await this.read();
      if (recipes.some((item) => item.id === recipe.id)) {
        throw new Error(`A tool recipe with id "${recipe.id}" already exists.`);
      }
      recipes.unshift(recipe);
      await this.write(recipes);
      return cloneRecipe(recipe);
    });
  }

  import(value: unknown): Promise<RecipeDefinition> {
    return this.exclusive(async () => {
      const candidate = isRecord(value) && value.id === undefined
        ? { ...value, id: randomUUID() }
        : value;
      const imported = validateRunnableRecipe(candidate);
      const recipes = await this.read();
      if (recipes.some((recipe) => recipe.id === imported.id)) {
        imported.id = randomUUID();
      }
      recipes.unshift(imported);
      await this.write(recipes);
      return cloneRecipe(imported);
    });
  }

  update(id: string, value: unknown): Promise<RecipeDefinition | undefined> {
    return this.exclusive(async () => {
      const recipes = await this.read();
      const index = recipes.findIndex((item) => item.id === id);
      if (index < 0) return undefined;
      const candidate = isRecord(value) ? { ...value, id } : value;
      const recipe = validateRunnableRecipe(candidate);
      recipes[index] = recipe;
      await this.write(recipes);
      return cloneRecipe(recipe);
    });
  }
}
