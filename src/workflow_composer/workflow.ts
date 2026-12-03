export type WorkflowInput = {
  name: string;
  label?: string;
  type?: "string" | "number" | "boolean" | "json";
  required?: boolean;
  default?: unknown;
  description?: string;
};

export type WorkflowStep = {
  id: string;
  tool: string;
  arguments: Record<string, unknown>;
};

export type WorkflowDefinition = {
  id: string;
  name: string;
  description?: string;
  inputs: WorkflowInput[];
  steps: WorkflowStep[];
};

export class WorkflowValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowValidationError";
  }
}

type InputReference = { $input: string };
type StepReference = { $step: string; path?: string };
type Reference = InputReference | StepReference;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isObject(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parseReference(value: Record<string, unknown>): Reference | undefined {
  if (Object.hasOwn(value, "$input")) {
    if (Object.keys(value).length !== 1 || !nonEmptyString(value.$input)) {
      throw new WorkflowValidationError('An input reference must look like { "$input": "name" }.');
    }
    return { $input: value.$input };
  }
  if (Object.hasOwn(value, "$step")) {
    if (
      !nonEmptyString(value.$step) ||
      Object.keys(value).some((key) => key !== "$step" && key !== "path") ||
      (value.path !== undefined && typeof value.path !== "string")
    ) {
      throw new WorkflowValidationError('A step reference must look like { "$step": "step-id", "path": "output.path" }.');
    }
    return value.path === undefined
      ? { $step: value.$step }
      : { $step: value.$step, path: value.path };
  }
  return undefined;
}

function walkReferences(
  value: unknown,
  visit: (reference: Reference) => void,
): void {
  if (Array.isArray(value)) {
    value.forEach((item) => walkReferences(item, visit));
    return;
  }
  if (!isPlainObject(value)) return;
  const reference = parseReference(value);
  if (reference) {
    visit(reference);
    return;
  }
  Object.values(value).forEach((item) => walkReferences(item, visit));
}

function validateInput(value: unknown, index: number): WorkflowInput {
  if (!isPlainObject(value) || !nonEmptyString(value.name)) {
    throw new WorkflowValidationError(`Input ${index + 1} needs a name.`);
  }
  if (value.label !== undefined && typeof value.label !== "string") {
    throw new WorkflowValidationError(`Input "${value.name}" has an invalid label.`);
  }
  if (value.description !== undefined && typeof value.description !== "string") {
    throw new WorkflowValidationError(`Input "${value.name}" has an invalid description.`);
  }
  if (value.type !== undefined && !["string", "number", "boolean", "json"].includes(String(value.type))) {
    throw new WorkflowValidationError(`Input "${value.name}" has an unsupported type.`);
  }
  if (value.required !== undefined && typeof value.required !== "boolean") {
    throw new WorkflowValidationError(`Input "${value.name}" must use a boolean required flag.`);
  }
  return value as WorkflowInput;
}

/** Validates an imported or submitted workflow and returns its normalized definition. */
export function validateWorkflow(value: unknown): WorkflowDefinition {
  if (!isPlainObject(value)) throw new WorkflowValidationError("Workflow must be a JSON object.");
  if (!nonEmptyString(value.id)) throw new WorkflowValidationError("Workflow needs an id.");
  if (!nonEmptyString(value.name)) throw new WorkflowValidationError("Workflow needs a name.");
  if (value.description !== undefined && typeof value.description !== "string") {
    throw new WorkflowValidationError("Workflow description must be a string.");
  }
  const inputs = value.inputs === undefined ? [] : value.inputs;
  if (!Array.isArray(inputs)) throw new WorkflowValidationError("Workflow inputs must be an array.");
  const normalizedInputs = inputs.map(validateInput);
  const inputNames = new Set<string>();
  for (const input of normalizedInputs) {
    if (inputNames.has(input.name)) throw new WorkflowValidationError(`Input "${input.name}" is defined more than once.`);
    inputNames.add(input.name);
  }

  if (!Array.isArray(value.steps) || value.steps.length === 0) {
    throw new WorkflowValidationError("Workflow needs at least one step.");
  }
  const steps: WorkflowStep[] = [];
  const previousStepIds = new Set<string>();
  for (const [index, candidate] of value.steps.entries()) {
    if (!isPlainObject(candidate) || !nonEmptyString(candidate.id) || !nonEmptyString(candidate.tool)) {
      throw new WorkflowValidationError(`Step ${index + 1} needs an id and tool name.`);
    }
    if (previousStepIds.has(candidate.id)) throw new WorkflowValidationError(`Step id "${candidate.id}" is used more than once.`);
    if (candidate.arguments !== undefined && !isPlainObject(candidate.arguments)) {
      throw new WorkflowValidationError(`Arguments for step "${candidate.id}" must be a JSON object.`);
    }
    const step: WorkflowStep = {
      id: candidate.id,
      tool: candidate.tool,
      arguments: (candidate.arguments ?? {}) as Record<string, unknown>,
    };
    walkReferences(step.arguments, (reference) => {
      if ("$input" in reference && !inputNames.has(reference.$input)) {
        throw new WorkflowValidationError(`Step "${step.id}" references unknown input "${reference.$input}".`);
      }
      if ("$step" in reference && !previousStepIds.has(reference.$step)) {
        throw new WorkflowValidationError(`Step "${step.id}" can only reference an earlier step; "${reference.$step}" is unavailable.`);
      }
      if ("path" in reference && reference.path !== undefined) validatePath(reference.path);
    });
    steps.push(step);
    previousStepIds.add(step.id);
  }

  return {
    id: value.id,
    name: value.name,
    ...(value.description === undefined ? {} : { description: value.description }),
    inputs: normalizedInputs,
    steps,
  };
}

function validatePath(path: string): string[] {
  if (path === "") return [];
  const parts = path.split(".");
  if (parts.some((part) => !part || ["__proto__", "prototype", "constructor"].includes(part))) {
    throw new WorkflowValidationError(`Invalid output reference path "${path}".`);
  }
  return parts;
}

function readPath(value: unknown, path: string | undefined, stepId: string): unknown {
  if (path === undefined || path === "") return value;
  const parts = validatePath(path);
  let current = value;
  for (const part of parts) {
    if (Array.isArray(current) && /^\d+$/.test(part)) {
      current = current[Number(part)];
    } else if (isObject(current) && Object.hasOwn(current, part)) {
      current = current[part];
    } else {
      throw new WorkflowValidationError(`Output reference "${stepId}.${path}" was not found.`);
    }
    if (current === undefined) throw new WorkflowValidationError(`Output reference "${stepId}.${path}" was not found.`);
  }
  return current;
}

function resolveValue(
  value: unknown,
  inputs: Record<string, unknown>,
  inputDefinitions: Map<string, WorkflowInput>,
  priorResults: Record<string, unknown>,
): unknown {
  if (Array.isArray(value)) return value.map((item) => resolveValue(item, inputs, inputDefinitions, priorResults));
  if (!isPlainObject(value)) return value;
  const reference = parseReference(value);
  if (reference && "$input" in reference) {
    const definition = inputDefinitions.get(reference.$input)!;
    if (Object.hasOwn(inputs, reference.$input)) return inputs[reference.$input];
    if (Object.hasOwn(definition, "default")) return definition.default;
    throw new WorkflowValidationError(`Workflow input "${reference.$input}" has no value.`);
  }
  if (reference && "$step" in reference) {
    if (!Object.hasOwn(priorResults, reference.$step)) {
      throw new WorkflowValidationError(`Step "${reference.$step}" has not run yet.`);
    }
    return readPath(priorResults[reference.$step], reference.path, reference.$step);
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, resolveValue(item, inputs, inputDefinitions, priorResults)]),
  );
}

/** Resolves one step's argument template from workflow inputs and earlier result objects. */
export function resolveStepArguments(
  workflowValue: WorkflowDefinition | unknown,
  stepId: string,
  inputs: Record<string, unknown>,
  priorResults: Record<string, unknown>,
): Record<string, unknown> {
  const workflow = validateWorkflow(workflowValue);
  if (!isPlainObject(inputs)) throw new WorkflowValidationError("Workflow inputs must be a JSON object.");
  if (!isPlainObject(priorResults)) throw new WorkflowValidationError("Prior step results must be a JSON object.");
  const stepIndex = workflow.steps.findIndex((step) => step.id === stepId);
  if (stepIndex === -1) throw new WorkflowValidationError(`Unknown workflow step "${stepId}".`);
  const inputDefinitions = new Map(workflow.inputs.map((input) => [input.name, input]));
  const step = workflow.steps[stepIndex]!;
  for (const [key, result] of Object.entries(priorResults)) {
    if (!workflow.steps.slice(0, stepIndex).some((previous) => previous.id === key)) {
      throw new WorkflowValidationError(`Prior result "${key}" is not from an earlier step.`);
    }
    if (result === undefined) throw new WorkflowValidationError(`Prior result "${key}" is empty.`);
  }
  return resolveValue(step.arguments, inputs, inputDefinitions, priorResults) as Record<string, unknown>;
}

/** Returns a compact summary suitable for displaying alongside a workflow JSON export. */
export function summarizeWorkflow(workflowValue: WorkflowDefinition | unknown): string {
  const workflow = validateWorkflow(workflowValue);
  const lines = [`${workflow.name} · ${workflow.steps.length} ${workflow.steps.length === 1 ? "step" : "steps"}`];
  if (workflow.description) lines.push(workflow.description);
  if (workflow.inputs.length) {
    lines.push(`Inputs: ${workflow.inputs.map((input) => input.label || input.name).join(", ")}`);
  }
  workflow.steps.forEach((step, index) => lines.push(`${index + 1}. ${step.tool}`));
  return lines.join("\n");
}
