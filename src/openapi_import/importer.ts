import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parse as parseYaml } from "yaml";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

type JsonObject = Record<string, unknown>;

export type OpenApiOperation = {
  name: string;
  group: string;
  method: string;
  path: string;
  summary: string;
  description: string;
  inputSchema: Tool["inputSchema"];
  tool: Tool;
};

export type OpenApiGroup = {
  name: string;
  description?: string;
  tools: string[];
};

export type OpenApiRequest = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
};

export type OpenApiTryResult = {
  request: OpenApiRequest;
  response: {
    status: number;
    statusText: string;
    headers: Record<string, string>;
    body: unknown;
  };
};

export type OpenApiImporter = {
  title: string;
  description: string;
  source: string;
  tools: Tool[];
  operations: OpenApiOperation[];
  groups: OpenApiGroup[];
  buildRequest(name: string, args?: JsonObject): OpenApiRequest;
  tryTool(input: { name: string; arguments?: JsonObject }): Promise<OpenApiTryResult>;
  callTool(input: { name: string; arguments?: JsonObject }): Promise<CallToolResult>;
};

const HTTP_METHODS = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);
const JSON_SCHEMA_KEYS = [
  "type", "title", "description", "format", "enum", "const", "default", "example",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
  "minLength", "maxLength", "pattern", "minItems", "maxItems", "uniqueItems",
  "minProperties", "maxProperties", "deprecated", "readOnly", "writeOnly",
] as const;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function resolveRef(document: JsonObject, value: unknown): JsonObject {
  if (!isObject(value) || typeof value.$ref !== "string" || !value.$ref.startsWith("#/")) return isObject(value) ? value : {};
  const target = value.$ref.slice(2).split("/").map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
  let current: unknown = document;
  for (const key of target) current = isObject(current) ? current[key] : undefined;
  if (!isObject(current)) throw new Error(`OpenAPI reference ${value.$ref} does not resolve to an object.`);
  return current;
}

function jsonSchema(document: JsonObject, value: unknown, seen = new Set<string>()): JsonObject {
  if (!isObject(value)) return {};
  if (typeof value.$ref === "string") {
    if (seen.has(value.$ref)) return { type: "object", description: stringValue(value.description) ?? "Recursive schema" };
    const nextSeen = new Set(seen);
    nextSeen.add(value.$ref);
    const resolved = jsonSchema(document, resolveRef(document, value), nextSeen);
    return { ...resolved, ...(stringValue(value.description) ? { description: value.description } : {}) };
  }
  const result: JsonObject = {};
  for (const key of JSON_SCHEMA_KEYS) if (value[key] !== undefined) result[key] = value[key];
  if (isObject(value.properties)) {
    result.properties = Object.fromEntries(Object.entries(value.properties).map(([key, schema]) => [key, jsonSchema(document, schema, seen)]));
  }
  if (Array.isArray(value.required)) result.required = value.required.filter((entry): entry is string => typeof entry === "string");
  if (isObject(value.items)) result.items = jsonSchema(document, value.items, seen);
  if (isObject(value.additionalProperties)) result.additionalProperties = jsonSchema(document, value.additionalProperties, seen);
  for (const key of ["oneOf", "anyOf", "allOf"] as const) {
    if (Array.isArray(value[key])) result[key] = value[key].map((schema) => jsonSchema(document, schema, seen));
  }
  if (value.nullable === true && typeof result.type === "string") result.type = [result.type, "null"];
  return result;
}

function operationName(value: unknown, method: string, route: string): string {
  const raw = stringValue(value) ?? `${method}_${route.replace(/[{}]/g, "").replace(/\//g, "_")}`;
  return raw.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^[-_]+|[-_]+$/g, "") || `${method}_operation`;
}

function describeOperation(operation: JsonObject, method: string, route: string, group: string): string {
  const summary = stringValue(operation.summary);
  const detail = stringValue(operation.description);
  const lead = summary ?? `${method.toUpperCase()} ${route}`;
  const parts = [lead];
  if (detail && detail !== lead) parts.push(detail);
  parts.push(`Group: ${group}. Calls ${method.toUpperCase()} ${route}.`);
  return parts.join("\n\n");
}

function collectParameters(document: JsonObject, pathItem: JsonObject, operation: JsonObject): JsonObject[] {
  const parameters = new Map<string, JsonObject>();
  for (const candidate of [pathItem.parameters, operation.parameters]) {
    if (!Array.isArray(candidate)) continue;
    for (const raw of candidate) {
      const parameter = resolveRef(document, raw);
      const name = stringValue(parameter.name);
      const where = stringValue(parameter.in);
      if (name && where) parameters.set(`${where}:${name}`, parameter);
    }
  }
  return [...parameters.values()];
}

function serverUrl(document: JsonObject, source: string, operation: JsonObject, pathItem: JsonObject): string {
  const candidate = [operation.servers, pathItem.servers, document.servers].find((entry) => Array.isArray(entry) && entry.length > 0);
  const server = Array.isArray(candidate) ? candidate[0] : undefined;
  let value = isObject(server) ? stringValue(server.url) : undefined;
  if (!value) {
    if (/^https?:\/\//i.test(source)) return new URL("/", source).origin;
    throw new Error("This OpenAPI document has no server URL. Add a `servers` entry before calling its tools.");
  }
  const variables = isObject(server) && isObject(server.variables) ? server.variables : {};
  value = value.replace(/\{([^}]+)\}/g, (_match, name: string) => {
    const variable = isObject(variables[name]) ? variables[name] : {};
    const defaultValue = stringValue(variable.default);
    if (!defaultValue) throw new Error(`OpenAPI server variable "${name}" needs a default value.`);
    return defaultValue;
  });
  if (/^https?:\/\//i.test(value)) return value.replace(/\/$/, "");
  if (/^https?:\/\//i.test(source)) return new URL(value, source).toString().replace(/\/$/, "");
  throw new Error(`OpenAPI server URL "${value}" is relative; use an absolute http(s) URL.`);
}

function scalar(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "object" ? JSON.stringify(value) : String(value);
}

function queryValues(parameter: JsonObject, value: unknown): Array<[string, string]> {
  const name = String(parameter.name);
  const style = stringValue(parameter.style) ?? "form";
  const explode = parameter.explode === undefined ? style === "form" : parameter.explode === true;
  if (Array.isArray(value)) {
    const values = value.map(scalar);
    if (style === "spaceDelimited") return [[name, values.join(" ")]];
    if (style === "pipeDelimited") return [[name, values.join("|")]];
    return explode ? values.map((item) => [name, item]) : [[name, values.join(",")]];
  }
  if (isObject(value)) {
    const entries = Object.entries(value).map(([key, item]) => [key, scalar(item)] as [string, string]);
    if (style === "deepObject") return entries.map(([key, item]) => [`${name}[${key}]`, item]);
    return explode ? entries : [[name, entries.flat().join(",")]];
  }
  return [[name, scalar(value)]];
}

function buildOperationRequest(
  document: JsonObject,
  source: string,
  operation: OpenApiOperation,
  rawOperation: JsonObject,
  pathItem: JsonObject,
  args: JsonObject,
): OpenApiRequest {
  const parameters = collectParameters(document, pathItem, rawOperation);
  let route = operation.path;
  const headers: Record<string, string> = { Accept: "application/json" };
  const query: Array<[string, string]> = [];
  for (const parameter of parameters) {
    const name = String(parameter.name);
    const where = String(parameter.in);
    if (where === "cookie") continue;
    const value = args[name];
    if (value === undefined || value === null) {
      if (parameter.required === true) throw new Error(`Missing required ${where} parameter "${name}".`);
      continue;
    }
    if (where === "path") {
      route = route.replaceAll(`{${name}}`, encodeURIComponent(scalar(value)));
    } else if (where === "query") {
      query.push(...queryValues(parameter, value));
    } else if (where === "header") {
      headers[name] = Array.isArray(value) ? value.map(scalar).join(",") : scalar(value);
    }
  }
  const requestBody = isObject(rawOperation.requestBody) ? resolveRef(document, rawOperation.requestBody) : {};
  const body = args.body;
  if (requestBody.required === true && body === undefined) throw new Error("Missing required JSON request body.");
  const method = operation.method.toUpperCase();
  const base = serverUrl(document, source, rawOperation, pathItem);
  const requestUrl = new URL(`${base.replace(/\/$/, "")}/${route.replace(/^\//, "")}`);
  for (const [key, value] of query) requestUrl.searchParams.append(key, value);
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return { method, url: requestUrl.toString(), headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) };
}

export function parseOpenApi(text: string, source = ""): OpenApiImporter {
  let parsed: unknown;
  try {
    parsed = parseYaml(text);
  } catch (error) {
    throw new Error(`Could not parse OpenAPI document: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isObject(parsed) || typeof parsed.openapi !== "string" || !/^3\./.test(parsed.openapi)) {
    throw new Error("Expected an OpenAPI 3.x document.");
  }
  if (!isObject(parsed.paths)) throw new Error("The OpenAPI document must include a paths object.");
  const document = parsed;
  const paths = document.paths as JsonObject;
  const info = isObject(document.info) ? document.info : {};
  const tags = new Map<string, string>();
  if (Array.isArray(document.tags)) {
    for (const tag of document.tags) {
      if (isObject(tag) && typeof tag.name === "string") tags.set(tag.name, stringValue(tag.description) ?? "");
    }
  }
  const operations: OpenApiOperation[] = [];
  const rawByName = new Map<string, { operation: JsonObject; pathItem: JsonObject }>();
  const nameCounts = new Map<string, number>();
  for (const [route, rawPathItem] of Object.entries(paths)) {
    const pathItem = resolveRef(document, rawPathItem);
    for (const [method, rawValue] of Object.entries(pathItem)) {
      if (!HTTP_METHODS.has(method.toLowerCase()) || !isObject(rawValue)) continue;
      const rawOperation = resolveRef(document, rawValue);
      const group = Array.isArray(rawOperation.tags) && typeof rawOperation.tags[0] === "string" ? rawOperation.tags[0] : "API";
      const baseName = operationName(rawOperation.operationId, method, route);
      const count = (nameCounts.get(baseName) ?? 0) + 1;
      nameCounts.set(baseName, count);
      const name = count === 1 ? baseName : `${baseName}_${count}`;
      const properties: Record<string, object> = {};
      const required: string[] = [];
      for (const parameter of collectParameters(document, pathItem, rawOperation)) {
        const name = stringValue(parameter.name);
        if (!name || !["path", "query", "header"].includes(String(parameter.in))) continue;
        const schema = isObject(parameter.schema) ? jsonSchema(document, parameter.schema) : {};
        properties[name] = { ...schema, description: stringValue(parameter.description) ?? schema.description, ...(parameter.required === true && !schema.description ? { description: `${parameter.in} parameter` } : {}) };
        if (parameter.required === true) required.push(name);
      }
      if (isObject(rawOperation.requestBody)) {
        const requestBody = resolveRef(document, rawOperation.requestBody);
        const content = isObject(requestBody.content) ? requestBody.content : {};
        const jsonEntry = Object.entries(content).find(([type]) => type === "application/json" || type.endsWith("+json"));
        if (jsonEntry) {
          const media = isObject(jsonEntry[1]) ? jsonEntry[1] : {};
          properties.body = {
            ...jsonSchema(document, media.schema),
            description: stringValue(requestBody.description) ?? "JSON request body",
          };
          if (requestBody.required === true) required.push("body");
        }
      }
      const description = describeOperation(rawOperation, method, route, group);
      const tool: Tool = {
        name,
        description,
        inputSchema: { type: "object", properties, ...(required.length ? { required } : {}) },
      };
      const op = {
        name,
        group,
        method: method.toLowerCase(),
        path: route,
        summary: stringValue(rawOperation.summary) ?? `${method.toUpperCase()} ${route}`,
        description,
        inputSchema: tool.inputSchema,
        tool,
      };
      operations.push(op);
      rawByName.set(name, { operation: rawOperation, pathItem });
    }
  }
  if (operations.length === 0) throw new Error("The OpenAPI document has no HTTP operations to import.");
  const groupMap = new Map<string, OpenApiGroup>();
  for (const operation of operations) {
    let group = groupMap.get(operation.group);
    if (!group) {
      group = { name: operation.group, ...(tags.get(operation.group) ? { description: tags.get(operation.group) } : {}), tools: [] };
      groupMap.set(operation.group, group);
    }
    group.tools.push(operation.name);
  }
  const importer: OpenApiImporter = {
    title: stringValue(info.title) ?? "Imported OpenAPI API",
    description: stringValue(info.description) ?? "",
    source,
    tools: operations.map((operation) => operation.tool),
    operations,
    groups: [...groupMap.values()],
    buildRequest(name, args = {}) {
      const operation = operations.find((entry) => entry.name === name);
      const raw = rawByName.get(name);
      if (!operation || !raw) throw new Error(`Unknown OpenAPI tool "${name}".`);
      return buildOperationRequest(document, source, operation, raw.operation, raw.pathItem, args);
    },
    async tryTool({ name, arguments: args = {} }) {
      const request = importer.buildRequest(name, args);
      const response = await fetch(request.url, {
        method: request.method,
        headers: request.headers,
        ...(request.body === undefined ? {} : { body: request.body }),
      });
      const text = await response.text();
      let body: unknown = text;
      try { body = text.length ? JSON.parse(text) : null; } catch { /* non-JSON response */ }
      return {
        request,
        response: {
          status: response.status,
          statusText: response.statusText,
          headers: Object.fromEntries(response.headers.entries()),
          body,
        },
      };
    },
    async callTool({ name, arguments: args = {} }) {
      const { request, response } = await importer.tryTool({ name, arguments: args });
      const { status, statusText, body } = response;
      const isError = status < 200 || status >= 300;
      const summary = `${request.method} ${request.url} → ${status} ${statusText}`;
      const output = body === null || body === "" ? summary : `${summary}\n\n${typeof body === "string" ? body : JSON.stringify(body, null, 2)}`;
      const result: CallToolResult = { content: [{ type: "text", text: output }], ...(isError ? { isError: true } : {}) };
      if (isObject(body)) result.structuredContent = body;
      return result;
    },
  };
  return importer;
}

export async function importOpenApi(source: string, sourceName?: string): Promise<OpenApiImporter> {
  let text: string;
  let sourceUrl = "";
  if (/^https?:\/\//i.test(source)) {
    const response = await fetch(source);
    if (!response.ok) throw new Error(`Could not download OpenAPI document (${response.status} ${response.statusText}).`);
    text = await response.text();
    sourceUrl = source;
  } else if (source.startsWith("file:")) {
    const url = new URL(source);
    text = await readFile(url, "utf8");
    sourceUrl = source;
  } else if (/\r?\n/.test(source) || /^\s*(?:\{|openapi:|---)/.test(source)) {
    text = source;
    sourceUrl = sourceName ?? "";
  } else {
    const filename = path.resolve(source);
    text = await readFile(filename, "utf8");
    sourceUrl = pathToFileURL(filename).toString();
  }
  return parseOpenApi(text, sourceUrl);
}
