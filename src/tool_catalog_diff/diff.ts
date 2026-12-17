export type ToolCatalogTool = {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
};

export type ToolCatalogParameterValue = {
  type: string;
  required: boolean;
  description?: string;
};

export type ToolCatalogParameterChange = {
  toolName: string;
  name: string;
  kind: "added" | "removed" | "changed";
  before?: ToolCatalogParameterValue;
  after?: ToolCatalogParameterValue;
  changedFields?: Array<"required" | "type" | "description">;
};

export type ToolCatalogToolDescriptionChange = {
  toolName: string;
  before?: string;
  after?: string;
};

export type ToolCatalogDiff = {
  addedTools: ToolCatalogTool[];
  removedTools: ToolCatalogTool[];
  parameterChanges: ToolCatalogParameterChange[];
  toolDescriptionChanges: ToolCatalogToolDescriptionChange[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function normalizeCatalogTool(value: unknown): ToolCatalogTool {
  if (!isRecord(value) || typeof value.name !== "string" || !value.name.trim()) {
    throw new Error("工具清单中的每个工具都必须包含名称。");
  }
  const inputSchema = isRecord(value.inputSchema) ? value.inputSchema : {};
  return {
    name: value.name,
    ...(typeof value.description === "string" ? { description: value.description } : {}),
    inputSchema: JSON.parse(JSON.stringify(inputSchema)) as Record<string, unknown>,
  };
}

function toolMap(tools: readonly unknown[]): Map<string, ToolCatalogTool> {
  return new Map(tools.map(normalizeCatalogTool).map((tool) => [tool.name, tool]));
}

function schemaType(schema: Record<string, unknown>): string {
  if (Array.isArray(schema.type)) {
    return [...new Set(schema.type.filter((type): type is string => typeof type === "string"))]
      .sort()
      .join(" | ") || "any";
  }
  if (typeof schema.type === "string") return schema.type;
  if (Array.isArray(schema.enum)) return "string";
  if (isRecord(schema.properties)) return "object";
  if (isRecord(schema.items)) return "array";
  return "any";
}

function parameterMap(tool: ToolCatalogTool): Map<string, ToolCatalogParameterValue> {
  const schema = tool.inputSchema;
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required)
    ? schema.required.filter((name): name is string => typeof name === "string")
    : []);
  return new Map(Object.entries(properties).map(([name, property]) => [name, {
    type: schemaType(isRecord(property) ? property : {}),
    required: required.has(name),
    ...(isRecord(property) && typeof property.description === "string"
      ? { description: property.description }
      : {}),
  }]));
}

/** Compare MCP tool-list data only. Names, not array/object order, define identity. */
export function compareToolCatalogs(
  beforeTools: readonly unknown[],
  afterTools: readonly unknown[],
): ToolCatalogDiff {
  const beforeByName = toolMap(beforeTools);
  const afterByName = toolMap(afterTools);
  const addedTools = [...afterByName.entries()]
    .filter(([name]) => !beforeByName.has(name))
    .map(([, tool]) => tool)
    .sort((left, right) => left.name.localeCompare(right.name));
  const removedTools = [...beforeByName.entries()]
    .filter(([name]) => !afterByName.has(name))
    .map(([, tool]) => tool)
    .sort((left, right) => left.name.localeCompare(right.name));
  const parameterChanges: ToolCatalogParameterChange[] = [];
  const toolDescriptionChanges: ToolCatalogToolDescriptionChange[] = [];

  for (const [toolName, beforeTool] of beforeByName) {
    const afterTool = afterByName.get(toolName);
    if (!afterTool) continue;
    if (beforeTool.description !== afterTool.description) {
      toolDescriptionChanges.push({
        toolName,
        ...(typeof beforeTool.description === "string" ? { before: beforeTool.description } : {}),
        ...(typeof afterTool.description === "string" ? { after: afterTool.description } : {}),
      });
    }
    const beforeParameters = parameterMap(beforeTool);
    const afterParameters = parameterMap(afterTool);
    const names = [...new Set([...beforeParameters.keys(), ...afterParameters.keys()])].sort();

    for (const name of names) {
      const before = beforeParameters.get(name);
      const after = afterParameters.get(name);
      if (!before && after) {
        parameterChanges.push({ toolName, name, kind: "added", after });
      } else if (before && !after) {
        parameterChanges.push({ toolName, name, kind: "removed", before });
      } else if (before && after) {
        const changedFields: Array<"required" | "type" | "description"> = [];
        if (before.required !== after.required) changedFields.push("required");
        if (before.type !== after.type) changedFields.push("type");
        if (before.description !== after.description) changedFields.push("description");
        if (changedFields.length) {
          parameterChanges.push({ toolName, name, kind: "changed", before, after, changedFields });
        }
      }
    }
  }

  parameterChanges.sort((left, right) =>
    left.toolName.localeCompare(right.toolName) || left.name.localeCompare(right.name),
  );
  toolDescriptionChanges.sort((left, right) => left.toolName.localeCompare(right.toolName));
  return { addedTools, removedTools, parameterChanges, toolDescriptionChanges };
}
