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
    throw new RecipeValidationError("A recipe needs an id and name.");
  }
  if (value.description !== undefined && typeof value.description !== "string") {
    throw new RecipeValidationError("Recipe description must be a string.");
  }
  if (!Array.isArray(value.inputs) || !Array.isArray(value.steps)) {
    throw new RecipeValidationError("Recipe inputs and steps must be arrays.");
  }

  const inputNames = new Set<string>();
  const inputs = value.inputs.map((input, index) => {
    if (!isRecord(input) || !nonEmptyString(input.name)) {
      throw new RecipeValidationError(`Input ${index + 1} needs a name.`);
    }
    if (inputNames.has(input.name)) {
      throw new RecipeValidationError(`Input name "${input.name}" is used more than once.`);
    }
    inputNames.add(input.name);
    if (input.label !== undefined && typeof input.label !== "string") {
      throw new RecipeValidationError(`Input "${input.name}" has an invalid label.`);
    }
    if (input.type !== undefined && !["string", "number", "boolean", "json"].includes(String(input.type))) {
      throw new RecipeValidationError(`Input "${input.name}" has an unsupported type.`);
    }
    if (input.required !== undefined && typeof input.required !== "boolean") {
      throw new RecipeValidationError(`Input "${input.name}" has an invalid required setting.`);
    }
    return input as RecipeInput;
  });

  const stepIds = new Set<string>();
  const steps = value.steps.map((step, index) => {
    if (!isRecord(step) || !nonEmptyString(step.id) || !nonEmptyString(step.tool) || !isRecord(step.arguments)) {
      throw new RecipeValidationError(`Step ${index + 1} needs an id, tool, and argument object.`);
    }
    if (stepIds.has(step.id)) {
      throw new RecipeValidationError(`Step id "${step.id}" is used more than once.`);
    }
    stepIds.add(step.id);
    return step as RecipeStep;
  });

  return {
    id: value.id,
    name: value.name,
    ...(typeof value.description === "string" ? { description: value.description } : {}),
    inputs,
    steps,
  };
}

export function resolveRecipeStepArguments(
  recipeValue: unknown,
  stepId: string,
  inputs: Record<string, unknown>,
  priorResults: Record<string, unknown>,
): Record<string, unknown> {
  const recipe = validateRecipe(recipeValue);
  const stepIndex = recipe.steps.findIndex((step) => step.id === stepId);
  if (stepIndex < 0) throw new RecipeValidationError("stepId must identify a step in the recipe.");

  const step = recipe.steps[stepIndex]!;
  const knownInputs = new Set(recipe.inputs.map((input) => input.name));
  const earlierSteps = new Set(recipe.steps.slice(0, stepIndex).map((prior) => prior.id));

  function resolve(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(resolve);
    if (!isRecord(value)) return value;
    if (Object.hasOwn(value, "$input")) {
      if (Object.keys(value).length !== 1 || !nonEmptyString(value.$input) || !knownInputs.has(value.$input)) {
        throw new RecipeValidationError('An input reference must identify a named recipe input.');
      }
      if (!Object.hasOwn(inputs, value.$input)) {
        throw new RecipeValidationError(`Enter a value for recipe input "${value.$input}".`);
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
        throw new RecipeValidationError('A step reference must select a field from an earlier recipe step.');
      }
      if (!Object.hasOwn(priorResults, value.$step)) {
        throw new RecipeValidationError(`Run the earlier step "${value.$step}" before using its result.`);
      }
      return readPath(priorResults[value.$step], value.path);
    }
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, resolve(entry)]));
  }

  return Object.fromEntries(Object.entries(step.arguments).map(([key, value]) => [key, resolve(value)]));
}

function readPath(value: unknown, path: unknown): unknown {
  if (path === undefined || path === "") return value;
  if (typeof path !== "string") throw new RecipeValidationError("Output field path must be a string.");
  let current = value;
  for (const part of path.split(".")) {
    if (!part || !isRecord(current) && !Array.isArray(current) || !Object.hasOwn(current, part)) {
      throw new RecipeValidationError(`Earlier step result has no field "${path}".`);
    }
    current = (current as Record<string, unknown>)[part];
  }
  if (current === undefined) throw new RecipeValidationError(`Earlier step result has no field "${path}".`);
  return current;
}
