import type { JsonSchema, ToolCatalogTool } from "../tool_catalog/catalog.js";

function markdownInline(value: unknown): string {
  return String(value ?? "").replace(/`/g, "\\`").replace(/\s+/g, " ").trim();
}

function schemaType(schema: JsonSchema): string {
  if (Array.isArray(schema.enum)) return "枚举";
  if (Array.isArray(schema.type)) {
    return schema.type.filter((type) => type !== "null").map((type) =>
      type === "array" && schema.items ? `array<${schemaLabel(schema.items)}>` : type,
    ).join(" | ") || "任意类型";
  }
  if (schema.type === "array" || schema.items) return schema.items ? `array<${schemaLabel(schema.items)}>` : "array";
  if (typeof schema.type === "string") return schema.type;
  if (schema.properties) return "object";
  return "任意类型";
}

function schemaLabel(schema: JsonSchema): string {
  if (Array.isArray(schema.enum)) {
    const values = schema.enum.map((value) => `\`${markdownInline(JSON.stringify(value) ?? value)}\``).join("、");
    return `枚举（${values}）`;
  }
  const type = schemaType(schema);
  return schema.format ? `${type}（${markdownInline(schema.format)}）` : type;
}

type Parameter = { name: string; schema: JsonSchema; required: boolean };

function catalogParameters(tool: ToolCatalogTool): Parameter[] {
  const schema = tool.inputSchema ?? {};
  const properties = schema.properties ?? Object.fromEntries(
    (tool.inputFields ?? []).map((field) => [field.name, field.schema ?? { type: field.type, description: field.description }]),
  );
  const required = new Set(tool.inputFields?.length
    ? tool.inputFields.filter((field) => field.required).map((field) => field.name)
    : schema.required ?? []);

  function flatten(currentProperties: Record<string, JsonSchema>, parentPath = "", requiredNames: string[] = []): Parameter[] {
    return Object.entries(currentProperties).flatMap(([name, fieldSchema]) => {
      const path = parentPath ? `${parentPath}.${name}` : name;
      const entries: Parameter[] = [{ name: path, schema: fieldSchema, required: requiredNames.includes(name) }];
      entries.push(...flattenNested(fieldSchema, path));
      return entries;
    });
  }

  function flattenNested(fieldSchema: JsonSchema, path: string): Parameter[] {
    const entries = fieldSchema.properties
      ? flatten(fieldSchema.properties, path, fieldSchema.required ?? [])
      : [];
    if (fieldSchema.items?.properties) {
      entries.push(...flatten(fieldSchema.items.properties, `${path}[]`, fieldSchema.items.required ?? []));
    } else if (fieldSchema.items?.items) {
      entries.push(...flattenNested(fieldSchema.items, `${path}[]`));
    }
    return entries;
  }

  return flatten(properties, "", [...required]);
}

export function renderServerToolCatalogMarkdown(tools: ToolCatalogTool[], unconnectedServers: string[] = []): string {
  const orderedTools = [...tools].sort((left, right) =>
    left.server.localeCompare(right.server, "zh-CN")
      || left.serverId.localeCompare(right.serverId, "zh-CN")
      || left.name.localeCompare(right.name, "zh-CN"),
  );
  const groups = new Map<string, { name: string; tools: ToolCatalogTool[] }>();
  for (const tool of orderedTools) {
    const group = groups.get(tool.serverId) ?? { name: tool.server || "已连接的服务器", tools: [] };
    group.tools.push(tool);
    groups.set(tool.serverId, group);
  }
  const sections = [...groups.values()].map((group) => {
    const tools = group.tools.map((tool) => {
      const lines = [
        `### \`${markdownInline(tool.name)}\``,
        "",
        markdownInline(tool.description) || "暂无用途说明。",
        "",
        "参数说明",
      ];
      const parameters = catalogParameters(tool);
      if (!parameters.length) {
        lines.push("", "- 无输入参数。");
      } else {
        for (const parameter of parameters) {
          const requirement = parameter.required ? "必填" : "选填";
          const description = markdownInline(parameter.schema.description) || "暂无说明。";
          lines.push("", `- \`${markdownInline(parameter.name)}\`（${schemaLabel(parameter.schema)}，${requirement}）— ${description}`);
        }
      }
      return lines.join("\n");
    });
    return [`## \`${markdownInline(group.name)}\``, "", ...tools.flatMap((tool, index) => index ? ["", tool] : [tool])].join("\n");
  });
  const unconnectedSection = unconnectedServers.length
    ? [
      "## 未连接服务",
      "",
      "以下已保存服务当前未连接，因此未纳入本次工具目录：",
      "",
      ...unconnectedServers.map((server) => `- ${markdownInline(server) || "未命名服务"}`),
    ]
    : [];

  return [
    "# MCP 服务器工具目录",
    "",
    `共 ${orderedTools.length} 个工具，来自 ${groups.size} 个已连接服务器。`,
    "",
    ...(sections.length ? sections.flatMap((section, index) => index ? ["---", "", section] : [section]) : ["尚未连接 MCP 服务，因此没有可导出的工具。请先连接服务并发现工具后再导出。"]),
    ...(unconnectedSection.length ? ["", ...unconnectedSection] : []),
    "",
  ].join("\n");
}
