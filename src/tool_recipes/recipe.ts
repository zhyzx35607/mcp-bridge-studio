export type RecipeInput = {
  name: string;
  label?: string;
  type?: "string" | "number" | "boolean" | "json";
  required?: boolean;
  default?: unknown;
};

export type RecipeStep = {
  id: string;
  tool: string;
  arguments: Record<string, unknown>;
};

export type RecipeDefinition = {
  id: string;
  name: string;
  description?: string;
  inputs: RecipeInput[];
  steps: RecipeStep[];
};

export class RecipeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecipeValidationError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function validateRecipe(value: unknown): RecipeDefinition {
  if (!isRecord(value) || !nonEmptyString(value.id) || !nonEmptyString(value.name)) {
    throw new RecipeValidationError("配方需要包含 ID 和名称。");
  }
  if (value.description !== undefined && typeof value.description !== "string") {
    throw new RecipeValidationError("配方说明必须是文本。");
  }
  if (!Array.isArray(value.inputs) || !Array.isArray(value.steps)) {
    throw new RecipeValidationError("配方输入和步骤必须是列表。");
  }
  const inputNames = new Set<string>();
  const inputs = value.inputs.map((input, index) => {
    if (!isRecord(input) || !nonEmptyString(input.name)) {
      throw new RecipeValidationError(`第 ${index + 1} 个输入需要填写名称。`);
    }
    if (inputNames.has(input.name)) {
      throw new RecipeValidationError(`输入名称“${input.name}”重复使用。`);
    }
    inputNames.add(input.name);
    if (input.label !== undefined && typeof input.label !== "string") {
      throw new RecipeValidationError(`输入“${input.name}”的显示名称无效。`);
    }
    if (input.type !== undefined && !["string", "number", "boolean", "json"].includes(String(input.type))) {
      throw new RecipeValidationError(`输入“${input.name}”的类型不受支持。`);
    }
    if (input.required !== undefined && typeof input.required !== "boolean") {
      throw new RecipeValidationError(`输入“${input.name}”的必填设置无效。`);
    }
    return {
      name: input.name,
      ...(typeof input.label === "string" ? { label: input.label } : {}),
      ...(input.type !== undefined ? { type: input.type as RecipeInput["type"] } : {}),
      ...(typeof input.required === "boolean" ? { required: input.required } : {}),
      ...(Object.hasOwn(input, "default") ? { default: input.default } : {}),
    };
  });

  const stepIds = new Set<string>();
  const steps = value.steps.map((step, index) => {
    if (!isRecord(step) || !nonEmptyString(step.id) || !nonEmptyString(step.tool) || !isRecord(step.arguments)) {
      throw new RecipeValidationError(`第 ${index + 1} 步需要包含 ID、工具名称和参数对象。`);
    }
    if (stepIds.has(step.id)) {
      throw new RecipeValidationError(`步骤 ID“${step.id}”重复使用。`);
    }
    stepIds.add(step.id);
    return { id: step.id, tool: step.tool, arguments: step.arguments };
  });

  return {
    id: value.id,
    name: value.name,
    ...(typeof value.description === "string" ? { description: value.description } : {}),
    inputs,
    steps,
  };
}

export function validateRunnableRecipe(value: unknown): RecipeDefinition {
  const recipe = validateRecipe(value);
  if (recipe.steps.length === 0) {
    throw new RecipeValidationError("可运行的工具配方至少需要一个步骤。");
  }
  return recipe;
}

export function resolveRecipeStepArguments(
  recipeValue: unknown,
  stepId: string,
  inputs: Record<string, unknown>,
  priorResults: Record<string, unknown>,
): Record<string, unknown> {
  const recipe = validateRecipe(recipeValue);
  const stepIndex = recipe.steps.findIndex((step) => step.id === stepId);
  if (stepIndex < 0) throw new RecipeValidationError("stepId 必须对应配方中的一个步骤。");

  const step = recipe.steps[stepIndex]!;
  const knownInputs = new Set(recipe.inputs.map((input) => input.name));
  const earlierSteps = new Set(recipe.steps.slice(0, stepIndex).map((prior) => prior.id));

  function resolve(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(resolve);
    if (!isRecord(value)) return value;
    if (Object.hasOwn(value, "$input")) {
      if (Object.keys(value).length !== 1 || !nonEmptyString(value.$input) || !knownInputs.has(value.$input)) {
        throw new RecipeValidationError("输入引用必须指向已命名的配方输入。");
      }
      if (!Object.hasOwn(inputs, value.$input)) {
        throw new RecipeValidationError(`请填写配方输入“${value.$input}”。`);
      }
      return inputs[value.$input];
    }
    if (Object.hasOwn(value, "$step")) {
      if (
        !nonEmptyString(value.$step) ||
        !earlierSteps.has(value.$step) ||
        Object.keys(value).some((key) => key !== "$step" && key !== "path") ||
        (value.path !== undefined && typeof value.path !== "string")
      ) {
        throw new RecipeValidationError("步骤引用必须选择前一步的结果字段。");
      }
      if (!Object.hasOwn(priorResults, value.$step)) {
        throw new RecipeValidationError(`请先运行步骤“${value.$step}”，再使用它的结果。`);
      }
      return readPath(priorResults[value.$step], value.path);
    }
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, resolve(entry)]));
  }

  return Object.fromEntries(Object.entries(step.arguments).map(([key, value]) => [key, resolve(value)]));
}

function readPath(value: unknown, path: unknown): unknown {
  if (path === undefined || path === "") return value;
  if (typeof path !== "string") throw new RecipeValidationError("结果字段路径必须是文本。");
  let current = value;
  for (const part of path.split(".")) {
    if (!part || !isRecord(current) && !Array.isArray(current) || !Object.hasOwn(current, part)) {
      throw new RecipeValidationError(`前一步结果中没有字段“${path}”。`);
    }
    current = (current as Record<string, unknown>)[part];
  }
  if (current === undefined) throw new RecipeValidationError(`前一步结果中没有字段“${path}”。`);
  return current;
}
