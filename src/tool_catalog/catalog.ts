export type JsonSchema = {
  type?: string | string[];
  title?: string;
  description?: string;
  format?: string;
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  examples?: unknown[];
  minimum?: number;
  minLength?: number;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  [key: string]: unknown;
};

export type CatalogInputField = {
  name: string;
  type: string;
  description?: string;
  required: boolean;
  exampleValue: unknown;
  schema: JsonSchema;
};

export type ToolCallExample = {
  label: string;
  arguments: Record<string, unknown>;
};

export type ToolCatalogTool = {
  id: string;
  serverId: string;
  server: string;
  name: string;
  capability: string;
  tags: string[];
  description: string;
  inputSchema: JsonSchema;
  inputFields: CatalogInputField[];
  examples: ToolCallExample[];
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
};

type ToolDefinition = {
  name: string;
  description?: string;
  inputSchema?: JsonSchema;
  examples?: unknown;
  annotations?: { title?: string; [key: string]: unknown };
};

const tagStopWords = new Set([
  "about", "after", "again", "all", "and", "are", "can", "for", "from", "into", "its",
  "that", "the", "this", "with", "your",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function schemaType(schema: JsonSchema): string {
  if (Array.isArray(schema.type)) return schema.type.filter((type) => type !== "null").join(" | ") || "any";
  if (typeof schema.type === "string") return schema.type;
  if (schema.enum) return "string";
  if (schema.properties) return "object";
  if (schema.items) return "array";
  return "any";
}

function exampleFor(name: string, schema: JsonSchema): unknown {
  if (Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0];
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];

  const type = schemaType(schema);
  const normalizedName = name.toLowerCase();
  if (type === "string") {
    if (schema.format === "date") return "2025-01-15";
    if (schema.format === "date-time") return "2025-01-15T12:00:00Z";
    if (schema.format === "email") return "alex@example.com";
    if (schema.format === "uri" || schema.format === "url") return "https://example.com";
    if (/^(path|file|filename|directory|dir)$/.test(normalizedName)) return "./example.txt";
    if (/^(query|search|term)$/.test(normalizedName)) return "example search";
    if (/^(url|uri|website)$/.test(normalizedName)) return "https://example.com";
    if (/^(name|title)$/.test(normalizedName)) return "Example";
    return "example";
  }
  if (type === "integer") return schema.minimum ?? 1;
  if (type === "number") return schema.minimum ?? 1;
  if (type === "boolean") return false;
  if (type === "array") return [];
  if (type === "object") return exampleObject(schema);
  return null;
}

function exampleObject(schema: JsonSchema): Record<string, unknown> {
  return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([name, field]) => [name, exampleFor(name, field)]));
}

export function getCatalogInputFields(inputSchema: JsonSchema = {}): CatalogInputField[] {
  const required = new Set(inputSchema.required ?? []);
  return Object.entries(inputSchema.properties ?? {}).map(([name, schema]) => ({
    name,
    type: schemaType(schema),
    ...(schema.description ? { description: schema.description } : {}),
    required: required.has(name),
    exampleValue: exampleFor(name, schema),
    schema,
  }));
}

function exampleArguments(inputSchema: JsonSchema): Record<string, unknown> {
  return exampleObject(inputSchema);
}

function toolExamples(value: unknown, fallback: Record<string, unknown>): ToolCallExample[] {
  if (!Array.isArray(value)) return [{ label: "Example input", arguments: fallback }];
  const examples = value.flatMap((entry, index): ToolCallExample[] => {
    const args = isRecord(entry) && isRecord(entry.arguments) ? entry.arguments : entry;
    if (!isRecord(args)) return [];
    const label = isRecord(entry) && typeof entry.label === "string" ? entry.label : `Example ${index + 1}`;
    return [{ label, arguments: args }];
  });
  return examples.length ? examples : [{ label: "Example input", arguments: fallback }];
}

function inferCapability(name: string, description: string): string {
  const text = `${name} ${description}`.toLowerCase();
  if (/search|find|lookup|query/.test(text)) return "Search";
  if (/file|directory|folder|path/.test(text)) return "Files";
  if (/image|photo|picture|visual/.test(text)) return "Images";
  if (/browser|web|http|url|fetch/.test(text)) return "Web";
  if (/database|sql|record|table/.test(text)) return "Data";
  if (/email|message|chat|notify/.test(text)) return "Communication";
  return "General";
}

function tagsFor(name: string, capability: string, description: string): string[] {
  const words = `${name} ${description}`.toLowerCase().match(/[a-z][a-z0-9-]{2,}/g) ?? [];
  return [...new Set([capability.toLowerCase(), ...words.filter((word) => !tagStopWords.has(word))])].slice(0, 8);
}

export function toCatalogTool(toolValue: unknown, serverId: string, serverName: string): ToolCatalogTool {
  if (!isRecord(toolValue) || typeof toolValue.name !== "string" || !toolValue.name.trim()) {
    throw new Error("An MCP tool needs a name to appear in the catalog.");
  }
  const tool = toolValue as ToolDefinition;
  const server = serverName.trim() || serverId;
  const description = typeof tool.description === "string" ? tool.description : "";
  const inputSchema = isRecord(tool.inputSchema) ? tool.inputSchema as JsonSchema : {};
  const capability = inferCapability(tool.name, description);
  return {
    id: `${serverId}:${tool.name}`,
    serverId,
    server,
    name: tool.name,
    capability,
    tags: tagsFor(tool.name, capability, description),
    description,
    inputSchema,
    inputFields: getCatalogInputFields(inputSchema),
    examples: toolExamples(tool.examples, exampleArguments(inputSchema)),
    ...(tool.annotations ? {
      annotations: {
        ...(typeof tool.annotations.readOnlyHint === "boolean" ? { readOnlyHint: tool.annotations.readOnlyHint } : {}),
        ...(typeof tool.annotations.destructiveHint === "boolean" ? { destructiveHint: tool.annotations.destructiveHint } : {}),
        ...(typeof tool.annotations.openWorldHint === "boolean" ? { openWorldHint: tool.annotations.openWorldHint } : {}),
      },
    } : {}),
  };
}
