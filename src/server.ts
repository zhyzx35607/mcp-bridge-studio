import { createRequire } from "node:module";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolRequest } from "@modelcontextprotocol/sdk/types.js";
import {
  resolveStepArguments,
  summarizeWorkflow,
  validateWorkflow,
  WorkflowValidationError,
  type WorkflowDefinition,
} from "./workflow_composer/workflow.js";
import {
  resolveRecipeStepArguments,
  RecipeValidationError,
  validateRunnableRecipe,
  type RecipeDefinition,
} from "./tool_recipes/recipe.js";
import { mountConnectionPlayground } from "./connection_playground/router.js";
import { mountConnectionCollection } from "./connection_collection/router.js";
import { mountMcpClientConfig } from "./mcp_client_config/router.js";
import { createServerImportRouter } from "./server_import/router.js";
import { mountResourcePacks } from "./resource_packs/router.js";
import { ArtifactStore } from "./artifact_gallery/store.js";
import { mountToolRecipes } from "./tool_recipes/router.js";
import { mountRecipeDefinitions } from "./tool_recipes/router.js";
import { mountResourceReader } from "./resource_reader/router.js";
import { mountPromptTemplates } from "./prompt_templates/router.js";
import { importOpenApi, type OpenApiImporter } from "./openapi_import/importer.js";
import { toCatalogTool } from "./tool_catalog/catalog.js";
import { mountToolBatches } from "./tool_batch/router.js";
import { ToolMediaResultStore } from "./tool_media_results/store.js";
import { mountToolMediaResults } from "./tool_media_results_ui/router.js";
import { mountResourceBrowser } from "./resource_browser/router.js";
import { generateToolSnippets } from "./tool_snippet_export/snippets.js";
import { generateCurlCommandExport } from "./curl_command_export/generator.js";
import { renderServerToolCatalogMarkdown } from "./server_tool_catalog/markdown.js";
import { ToolCallHistoryStore, type ToolCallHistoryEntry, type ToolCallHistoryInput } from "./tool_call_history/store.js";
import { mountToolCallHistory } from "./tool_call_history/router.js";
import { mountCallHistorySearch } from "./call_history_search/router.js";
import { ResultPinboardStore } from "./result_pinboard/store.js";
import { mountResultPinboard } from "./result_pinboard/router.js";
import { mountToolWorkflows } from "./tool_workflows/router.js";
import { mountToolForms } from "./tool_forms/router.js";
import { mountToolFavorites } from "./tool_favorites/router.js";
import { mountToolFormPresets } from "./tool_parameter_presets/router.js";
import { mountToolCatalogDiff } from "./tool_catalog_diff/router.js";
import { mountToolCallPresets } from "./tool_call_presets/router.js";
import type { ConnectionProfile } from "./connection_playground/router.js";

const require = createRequire(import.meta.url);
const version = "1.0.0";

type Options = {
  command?: string;
  args: string[];
  cwd?: string;
  openApiSource?: string;
  resourceBrowserDemo: boolean;
  host: string;
  port: number;
};

function parseOptions(argv: string[]): Options {
  let command: string | undefined;
  let args: string[] = [];
  let cwd: string | undefined;
  let openApiSource: string | undefined;
  let resourceBrowserDemo = false;
  let port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? "127.0.0.1";

  for (let i = 0; i < argv.length; i += 1) {
    const option = argv[i];
    if (option === "--demo") {
      const selectedDirectory = argv[i + 1] && !argv[i + 1]!.startsWith("--")
        ? argv[++i]!
        : "examples/sample-files";
      const directory = path.resolve(selectedDirectory);
      command = process.execPath;
      args = [require.resolve("@modelcontextprotocol/server-filesystem/dist/index.js"), directory];
      cwd = directory;
    } else if (option === "--resource-browser-demo") {
      resourceBrowserDemo = true;
    } else if (option === "--command") {
      command = argv[++i];
      if (!command) throw new Error("--command needs an executable path");
    } else if (option === "--openapi") {
      openApiSource = argv[++i];
      if (!openApiSource) throw new Error("--openapi needs a file path or URL");
    } else if (option === "--arg") {
      const value = argv[++i];
      if (value === undefined) throw new Error("--arg needs a value");
      args.push(value);
    } else if (option === "--port") {
      port = Number(argv[++i]);
    } else if (option === "--help" || option === "-h") {
      console.log(`MCP Bridge Studio 本地工作台与 HTTP 桥接服务\n\n用法：\n  npm run dev [-- --port 3000]\n  npm run dev -- --demo [目录] [--port 3000]\n  npm run dev -- --resource-browser-demo [--port 3000]\n  npm run dev -- --command <可执行程序> [--arg <参数> ...] [--port 3000]\n  mcp-bridge import-openapi <文件或网址> --serve [--port 7331]\n\n工作台启动后可在浏览器中连接 MCP 服务器。资源浏览示例会自动连接本地文档服务器。HOST 默认为 127.0.0.1。`);
      process.exit(0);
    } else {
      throw new Error(`未知选项：${option}`);
    }
  }

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("PORT/--port 必须是 0 到 65535 之间的整数");
  }
  return { command, args, cwd, openApiSource, resourceBrowserDemo, host, port };
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  if (options.cwd) options.cwd = await realpath(options.cwd);
  let importedOpenApi: OpenApiImporter | undefined = options.openApiSource
    ? await importOpenApi(options.openApiSource)
    : undefined;
  let client: Client | undefined;
  if (options.command) {
    client = new Client({ name: "mcp-tool-explorer", version });
    const stdio = new StdioClientTransport({
      command: options.command,
      args: options.args,
      cwd: options.cwd,
      stderr: "inherit",
    });

    stdio.onerror = (error) => console.error("MCP stdio connection error:", error.message);
    stdio.onclose = () => console.error("MCP stdio server closed the connection.");

    await client.connect(stdio);
    const tools = await listAllTools(client);
    console.log(`Connected to MCP server; discovered ${tools.length} tool(s).`);
  }

  const app = express();
  app.use(express.json({ limit: "20mb" }));
  const artifacts = new ArtifactStore();
  const toolMedia = new ToolMediaResultStore();
  const toolCallHistory = new ToolCallHistoryStore(path.resolve(process.cwd(), ".tmp"));
  mountToolCallHistory(app, toolCallHistory);
  mountCallHistorySearch(app, toolCallHistory);
  mountResultPinboard(app, new ResultPinboardStore(path.resolve(process.cwd(), ".tmp")), toolCallHistory);
  mountToolFavorites(app, path.resolve(process.cwd(), ".tmp"));
  mountToolFormPresets(app, path.resolve(process.cwd(), ".tmp"));
  const saveToolCallEntry = async (entry: ToolCallHistoryInput): Promise<ToolCallHistoryEntry | undefined> => {
    try {
      return await toolCallHistory.record(entry);
    } catch (recordError) {
      console.error("Failed to save MCP tool call history:", errorMessage(recordError));
      return undefined;
    }
  };
  const recordToolCallEntry = async (entry: ToolCallHistoryInput): Promise<void> => {
    await saveToolCallEntry(entry);
  };
  const recordToolCall = async (
    serverId: string,
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    executedAt: string,
    startedAt: bigint,
    result?: unknown,
    error?: string,
  ): Promise<ToolCallHistoryEntry | undefined> => {
    return saveToolCallEntry({
      serverId,
      serverName,
      toolName,
      arguments: args,
      ...(result !== undefined ? { result } : {}),
      ...(error ? { error } : {}),
      durationMs: Number(process.hrtime.bigint() - startedAt) / 1_000_000,
      executedAt,
    });
  };
  mountToolMediaResults(app, toolMedia);
  const playground = mountConnectionPlayground(app, undefined, artifacts, toolMedia, recordToolCallEntry);
  const cliProfile = (): ConnectionProfile | undefined => client && options.command ? {
    id: `cli-${path.basename(options.command)}`,
    name: path.basename(options.command),
    transport: "stdio",
    command: options.command,
    args: options.args,
    ...(options.cwd ? { cwd: options.cwd } : {}),
  } : undefined;
  const currentProfile = (): ConnectionProfile | undefined => client && options.command
    ? cliProfile()
    : playground.getActiveProfile();
  mountToolCallPresets(app, path.resolve(process.cwd(), ".tmp"), async ({ serverId, toolName, arguments: args }) => {
    const session = playground.getConnectedClients().find(({ profile }) => profile.id === serverId);
    const commandProfile = cliProfile();
    const sessionClient = session?.client ?? (client && serverId === commandProfile?.id ? client : undefined);
    const serverName = session?.profile.name
      ?? (serverId === commandProfile?.id && commandProfile ? commandProfile.name : undefined)
      ?? (serverId === "openapi" ? importedOpenApi?.title : undefined)
      ?? serverId;
    const executedAt = new Date().toISOString();
    const startedAt = process.hrtime.bigint();
    try {
      const result = sessionClient
        ? await sessionClient.callTool({ name: toolName, arguments: args })
        : serverId === "openapi" && importedOpenApi
          ? await importedOpenApi.callTool({ name: toolName, arguments: args })
          : undefined;
      if (!result) throw new Error("模板关联的 MCP 连接已断开，请重新连接后再试。");
      const historyEntry = await toolCallHistory.record({
        serverId,
        serverName,
        toolName,
        arguments: args,
        result,
        durationMs: Number(process.hrtime.bigint() - startedAt) / 1_000_000,
        executedAt,
      });
      artifacts.capture(toolName, result);
      toolMedia.capture(toolName, result);
      return {
        historyCallId: historyEntry.id,
        status: result.isError === true ? "failed" : "success",
        executedAt,
        result,
        durationMs: historyEntry.durationMs,
      };
    } catch (error) {
      const message = errorMessage(error);
      const historyEntry = await toolCallHistory.record({
        serverId,
        serverName,
        toolName,
        arguments: args,
        error: message,
        durationMs: Number(process.hrtime.bigint() - startedAt) / 1_000_000,
        executedAt,
      });
      return {
        historyCallId: historyEntry.id,
        status: "failed",
        executedAt,
        result: { error: message },
        durationMs: historyEntry.durationMs,
      };
    }
  });
  mountToolCatalogDiff(app, path.resolve(process.cwd(), ".tmp"), (serverId) => {
    const connected = playground.getConnectedClients().find(({ profile }) => profile.id === serverId);
    if (connected) return {
      id: connected.profile.id,
      name: connected.profile.name,
      listTools: () => listAllTools(connected.client),
    };
    const commandLineProfile = cliProfile();
    if (client && commandLineProfile?.id === serverId) return {
      id: commandLineProfile.id,
      name: commandLineProfile.name,
      listTools: () => listAllTools(client!),
    };
    return undefined;
  });
  mountToolForms(
    app,
    (serverId) => playground.getConnectedClients().find(({ profile }) => profile.id === serverId)?.client
      ?? (client && serverId === cliProfile()?.id ? client : undefined),
    (serverId) => playground.getConnectedClients().find(({ profile }) => profile.id === serverId)?.profile.name
      ?? (serverId === cliProfile()?.id && options.command ? path.basename(options.command) : undefined)
      ?? (serverId === "openapi" ? importedOpenApi?.title : undefined),
    toolCallHistory,
    (serverId) => serverId === "openapi" && importedOpenApi ? importedOpenApi.tools : undefined,
  );
  mountConnectionCollection(app, playground);
  mountMcpClientConfig(app, playground);
  app.use("/api/server-import", createServerImportRouter(playground));
  const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const resourceDemoProfile = {
    id: "resource-browser-demo",
    name: "资源浏览示例",
    transport: "stdio" as const,
    command: process.execPath,
    args: [path.join(repositoryRoot, "examples/resource-browser/server.mjs")],
    cwd: repositoryRoot,
  };
  if (options.resourceBrowserDemo) {
    await playground.connectProfile(resourceDemoProfile);
  }
  const currentClient = () => client ?? playground.getClient();
  const toolRecipeConnection = () => {
    const active = playground.getProfileReference();
    if (active) return active;
    const profile = cliProfile();
    return client && profile ? { id: profile.id, name: profile.name } : undefined;
  };
  const toolRecipeClient = (connection?: { id?: string; name?: string }) => {
    const reference = connection ?? toolRecipeConnection();
    if (!reference || (!reference.id && !reference.name)) return currentClient();

    const connected = playground.getConnectedClients().find(({ profile }) => reference.id
      ? profile.id === reference.id
      : profile.name === reference.name);
    if (connected) return connected.client;

    const commandProfile = cliProfile();
    const matchesCommand = commandProfile && (reference.id
      ? reference.id === commandProfile.id
      : reference.name === commandProfile.name);
    return matchesCommand ? client : undefined;
  };
  const promptTemplatesClient = () => playground.getClient() ?? client;
  mountResourceBrowser(app, () => [
    ...playground.getConnectedClients().map(({ profile, client: connectedClient }) => ({
      profile: { id: profile.id, name: profile.name },
      client: connectedClient,
    })),
    ...(client && options.command ? [{
      profile: { id: `cli-${path.basename(options.command)}`, name: path.basename(options.command) },
      client,
    }] : []),
  ]);
  app.get("/api/resource-browser/demo-profile", (_request, response) => response.json(resourceDemoProfile));
  mountToolBatches(
    app,
    path.resolve(process.cwd(), ".tmp"),
    (serverId) => playground.getConnectedClients().find(({ profile }) => profile.id === serverId)?.client
      ?? (client && serverId === `cli-${options.command ? path.basename(options.command) : ""}` ? client : undefined),
    (serverId) => playground.getConnectedClients().find(({ profile }) => profile.id === serverId)?.profile.name
      ?? (client && serverId === `cli-${options.command ? path.basename(options.command) : ""}` ? path.basename(options.command!) : undefined),
    recordToolCallEntry,
  );
  mountToolWorkflows(
    app,
    path.resolve(process.cwd(), ".tmp"),
    (serverId) => playground.getConnectedClients().find(({ profile }) => profile.id === serverId)?.client
      ?? (client && serverId === cliProfile()?.id ? client : undefined),
    (serverId) => playground.getConnectedClients().find(({ profile }) => profile.id === serverId)?.profile.name
      ?? (client && serverId === cliProfile()?.id ? path.basename(options.command!) : undefined),
    recordToolCallEntry,
  );
  mountResourceReader(app, currentClient);
  mountPromptTemplates(app, promptTemplatesClient);
  mountToolRecipes(
    app,
    path.resolve(process.cwd(), ".tmp"),
    toolRecipeClient,
    toolRecipeConnection,
    artifacts,
    recordToolCallEntry,
  );
  mountRecipeDefinitions(app, path.resolve(process.cwd(), ".tmp"));

  app.get("/api/artifacts", (_request, response) => {
    response.json({ artifacts: artifacts.list() });
  });

  app.get("/api/artifacts/:id/:format", (request, response) => {
    if (request.params.format !== "preview" && request.params.format !== "download") {
      response.status(404).json({ error: "Artifact not found." });
      return;
    }
    const artifact = artifacts.get(request.params.id);
    if (!artifact) {
      response.status(404).json({ error: "Artifact not found." });
      return;
    }
    response.set("Content-Type", artifact.mimeType);
    response.set("Cache-Control", "no-store");
    response.set("X-Content-Type-Options", "nosniff");
    if (request.params.format === "download") {
      response.set("Content-Disposition", `attachment; filename="${artifact.name}"`);
    }
    response.send(artifact.bytes);
  });
  mountResourcePacks(
    app,
    currentClient,
    path.resolve(process.cwd(), ".tmp"),
    () => client
      ? client.getServerVersion()?.name ?? (options.command ? path.basename(options.command) : undefined)
      : playground.getProfileName() ?? playground.getClient()?.getServerVersion()?.name,
  );

  app.get("/api/tools", async (_request, response) => {
    const connectedClient = currentClient();
    if (!connectedClient) {
      if (importedOpenApi) {
        response.json({ tools: importedOpenApi.tools });
        return;
      }
      response.status(503).json({ error: "Connect an MCP server in the playground first." });
      return;
    }
    try {
      response.json({ tools: await listAllTools(connectedClient) });
    } catch (error) {
      response.status(502).json({ error: errorMessage(error) });
    }
  });

  const getToolCatalog = async () => {
    const entries = await Promise.all(playground.getConnectedClients().map(async ({ profile, client: sessionClient }) => {
      if (!sessionClient.getServerCapabilities()?.tools) return [];
      const tools = await listAllTools(sessionClient);
      return tools.map((tool) => toCatalogTool(tool, profile.id, profile.name));
    }));
    if (client && options.command && client.getServerCapabilities()?.tools) {
      const tools = await listAllTools(client);
      entries.push(tools.map((tool) => toCatalogTool(tool, `cli-${path.basename(options.command!)}`, path.basename(options.command!))));
    }
    if (importedOpenApi) {
      entries.push(importedOpenApi.tools.map((tool) => toCatalogTool(tool, "openapi", importedOpenApi!.title)));
    }
    return entries.flat();
  };

  app.get("/api/tool-catalog", async (_request, response) => {
    try {
      response.json({ tools: await getToolCatalog() });
    } catch (error) {
      response.status(502).json({ error: errorMessage(error) });
    }
  });

  app.get("/api/tool-catalog/markdown", async (_request, response) => {
    try {
      const tools = await getToolCatalog();
      const connectedIds = new Set(playground.getConnectedClients().map(({ profile }) => profile.id));
      const unconnectedServers = (await playground.getProfiles())
        .filter((profile) => !connectedIds.has(profile.id))
        .map(({ name }) => name);
      response
        .attachment("MCP工具目录.md")
        .set("Content-Type", "text/markdown; charset=utf-8")
        .set("Cache-Control", "no-store")
        .set("X-Content-Type-Options", "nosniff")
        .send(renderServerToolCatalogMarkdown(tools, unconnectedServers));
    } catch (error) {
      response.status(502).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/tool-catalog/:serverId/:name/snippets", (request, response) => {
    const supplied = request.body?.arguments;
    if (supplied !== undefined && !isRecord(supplied)) {
      response.status(400).json({ error: "arguments must be a JSON object" });
      return;
    }

    const { serverId, name } = request.params;
    const session = playground.getConnectedClients().find(({ profile }) => profile.id === serverId);
    const commandProfile = cliProfile();
    const profile = session?.profile ?? (client && serverId === commandProfile?.id ? commandProfile : undefined);
    if (!profile || (profile.transport !== "stdio" && profile.transport !== "http")) {
      response.status(404).json({ error: "That tool server is no longer connected." });
      return;
    }

    response.set("Cache-Control", "no-store").json({
      snippets: generateToolSnippets(name, supplied ?? {}, profile),
    });
  });

  app.post("/api/tool-catalog/:serverId/:name/call", async (request, response) => {
    const supplied = request.body?.arguments;
    if (supplied !== undefined && !isRecord(supplied)) {
      response.status(400).json({ error: "arguments must be a JSON object" });
      return;
    }
    const { serverId, name } = request.params;
    const session = playground.getConnectedClients().find(({ profile }) => profile.id === serverId);
    const commandProfile = cliProfile();
    const sessionClient = session?.client ?? (client && serverId === commandProfile?.id ? client : undefined);
    const profile = session?.profile ?? (serverId === commandProfile?.id ? commandProfile : undefined);
    const args = supplied ?? {};
    const jsonRpc = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } };
    const executedAt = new Date().toISOString();
    const start = process.hrtime.bigint();
    try {
      const result = sessionClient
        ? await sessionClient.callTool({ name, arguments: args })
        : serverId === "openapi" && importedOpenApi
          ? await importedOpenApi.callTool({ name, arguments: args })
          : undefined;
      if (!result) {
        response.status(404).json({ error: "That tool server is no longer connected." });
        return;
      }
      const historyEntry = await recordToolCall(serverId, profile?.name ?? (serverId === "openapi" ? importedOpenApi?.title : undefined) ?? serverId, name, args, executedAt, start, result);
      const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
      response.json({
        result,
        durationMs: Math.round(durationMs * 100) / 100,
        request: jsonRpc,
        ...(historyEntry ? { historyCallId: historyEntry.id } : {}),
        artifacts: artifacts.capture(name, result),
        media: toolMedia.capture(name, result),
        ...(profile && result.isError !== true ? { snippets: generateToolSnippets(name, args, profile) } : {}),
        ...(profile && result.isError !== true ? { curlExport: generateCurlCommandExport(name, args, result, profile) } : {}),
      });
    } catch (error) {
      const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
      await recordToolCall(serverId, profile?.name ?? serverId, name, args, executedAt, start, undefined, errorMessage(error));
      response.status(502).json({ error: errorMessage(error), durationMs: Math.round(durationMs * 100) / 100, request: jsonRpc });
    }
  });

  app.post("/api/tools/:name", async (request, response) => {
    const supplied = request.body?.arguments;
    if (supplied !== undefined && (typeof supplied !== "object" || supplied === null || Array.isArray(supplied))) {
      response.status(400).json({ error: "arguments must be a JSON object" });
      return;
    }
    const connectedClient = currentClient();
    const connectedProfile = currentProfile();
    const name = request.params.name;
    const args = supplied ?? {};
    const historyServerId = connectedProfile?.id ?? (importedOpenApi ? "openapi" : "unknown");
    const historyServerName = connectedProfile?.name ?? (importedOpenApi?.title ?? historyServerId);
    const executedAt = new Date().toISOString();
    const startedAt = process.hrtime.bigint();
    if (!connectedClient) {
      if (importedOpenApi) {
        try {
          const result = await importedOpenApi.callTool({ name, arguments: args });
          await recordToolCall(historyServerId, historyServerName, name, args, executedAt, startedAt, result);
          response.json({ ...result, media: toolMedia.capture(request.params.name, result) });
        } catch (error) {
          await recordToolCall(historyServerId, historyServerName, name, args, executedAt, startedAt, undefined, errorMessage(error));
          response.status(502).json({ error: errorMessage(error) });
        }
        return;
      }
      response.status(503).json({ error: "Connect an MCP server in the playground first." });
      return;
    }
    try {
      const result = await connectedClient.callTool({ name, arguments: args });
      await recordToolCall(historyServerId, historyServerName, name, args, executedAt, startedAt, result);
      response.json({
        ...result,
        artifacts: artifacts.capture(request.params.name, result),
        media: toolMedia.capture(request.params.name, result),
        ...(connectedProfile && result.isError !== true
          ? { snippets: generateToolSnippets(request.params.name, supplied ?? {}, connectedProfile) }
          : {}),
        ...(connectedProfile && result.isError !== true
          ? { curlExport: generateCurlCommandExport(request.params.name, supplied ?? {}, result, connectedProfile) }
          : {}),
      });
    } catch (error) {
      await recordToolCall(historyServerId, historyServerName, name, args, executedAt, startedAt, undefined, errorMessage(error));
      response.status(502).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/openapi/preview", async (request, response) => {
    try {
      const importer = await importOpenApi(request.body?.source, request.body?.filename);
      response.json({ title: importer.title, description: importer.description, operations: importer.operations });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/openapi/try", async (request, response) => {
    try {
      const importer = await importOpenApi(request.body?.source, request.body?.filename);
      const name = request.body?.operation;
      const args = request.body?.arguments ?? {};
      if (typeof name !== "string" || !isRecord(args)) {
        response.status(400).json({ error: "operation and arguments must identify an operation and JSON object." });
        return;
      }
      response.json(await importer.tryTool({ name, arguments: args }));
    } catch (error) {
      response.status(502).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/openapi/launch", async (request, response) => {
    try {
      importedOpenApi = await importOpenApi(request.body?.source, request.body?.filename);
      response.json({ tools: importedOpenApi.tools });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/workflows/run-step", async (request, response) => {
    let workflow: WorkflowDefinition;
    let stepId: string;
    let inputs: Record<string, unknown>;
    let priorResults: Record<string, unknown>;
    let argumentsObject: Record<string, unknown>;

    try {
      workflow = validateWorkflow(request.body?.workflow);
      stepId = request.body?.stepId;
      inputs = request.body?.inputs ?? {};
      priorResults = request.body?.priorResults ?? {};
      if (typeof stepId !== "string" || !workflow.steps.some((step) => step.id === stepId)) {
        throw new WorkflowValidationError("stepId must identify a step in the workflow.");
      }
      if (!isRecord(inputs) || !isRecord(priorResults)) {
        throw new WorkflowValidationError("inputs and priorResults must be JSON objects.");
      }
      argumentsObject = resolveStepArguments(workflow, stepId, inputs, priorResults);
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
      return;
    }

    const step = workflow.steps.find((candidate) => candidate.id === stepId)!;
    const connectedClient = currentClient();
    if (!connectedClient) {
      response.status(409).json({ error: "Connect an MCP server in the playground before running workflows." });
      return;
    }
    const historyProfile = currentProfile();
    const executedAt = new Date().toISOString();
    const startedAt = process.hrtime.bigint();
    try {
      const result = await connectedClient.callTool({ name: step.tool, arguments: argumentsObject });
      if (historyProfile) await recordToolCall(historyProfile.id, historyProfile.name, step.tool, argumentsObject, executedAt, startedAt, result);
      const callArtifacts = artifacts.capture(step.tool, result);
      response.json({
        arguments: argumentsObject,
        result,
        artifacts: callArtifacts,
        workflowSummary: summarizeWorkflow(workflow),
      });
    } catch (error) {
      if (historyProfile) await recordToolCall(historyProfile.id, historyProfile.name, step.tool, argumentsObject, executedAt, startedAt, undefined, errorMessage(error));
      response.status(502).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/tool-recipes/run-step", async (request, response) => {
    let recipe: RecipeDefinition;
    let stepId: string;
    let inputs: Record<string, unknown>;
    let priorResults: Record<string, unknown>;
    let argumentsObject: Record<string, unknown>;

    try {
      recipe = validateRunnableRecipe(request.body?.recipe);
      stepId = request.body?.stepId;
      inputs = request.body?.inputs ?? {};
      priorResults = request.body?.priorResults ?? {};
      if (typeof stepId !== "string") throw new RecipeValidationError("stepId 必须对应配方中的一个步骤。");
      if (!isRecord(inputs) || !isRecord(priorResults)) {
        throw new RecipeValidationError("配方输入和前序结果必须是 JSON 对象。");
      }
      argumentsObject = resolveRecipeStepArguments(recipe, stepId, inputs, priorResults);
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
      return;
    }

    const step = recipe.steps.find((candidate) => candidate.id === stepId)!;
    if (request.body?.confirmed !== true) {
      response.json({ arguments: argumentsObject });
      return;
    }

    const connectedClient = currentClient();
    if (!connectedClient) {
      response.status(409).json({ error: "请先连接 MCP 服务器，再运行配方。" });
      return;
    }
    const historyProfile = currentProfile();
    const executedAt = new Date().toISOString();
    const requestExample = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: step.tool, arguments: argumentsObject },
    };
    const start = process.hrtime.bigint();
    try {
      const result = await connectedClient.callTool({ name: step.tool, arguments: argumentsObject });
      if (historyProfile) await recordToolCall(historyProfile.id, historyProfile.name, step.tool, argumentsObject, executedAt, start, result);
      const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
      response.json({
        arguments: argumentsObject,
        result,
        durationMs: Math.round(durationMs * 100) / 100,
        request: requestExample,
        artifacts: artifacts.capture(step.tool, result),
      });
    } catch (error) {
      if (historyProfile) await recordToolCall(historyProfile.id, historyProfile.name, step.tool, argumentsObject, executedAt, start, undefined, errorMessage(error));
      response.status(502).json({ error: errorMessage(error), request: requestExample });
    }
  });

  app.all("/mcp", async (request, response, next) => {
    const connectedClient = currentClient();
    if (!connectedClient && !importedOpenApi) {
      response.status(503).json({ error: "Connect an MCP server in the playground first." });
      return;
    }
    const bridge = new Server({ name: "mcp-tool-explorer-http", version }, { capabilities: { tools: {} } });
    const httpTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    bridge.setRequestHandler(ListToolsRequestSchema, async (incoming) => {
      if (!connectedClient) {
        if (!importedOpenApi) throw new Error("The OpenAPI bridge is no longer enabled.");
        return { tools: importedOpenApi.tools };
      }
      return connectedClient.listTools(incoming.params?.cursor ? { cursor: incoming.params.cursor } : undefined);
    });
    bridge.setRequestHandler(CallToolRequestSchema, async (incoming) => {
      const args = incoming.params.arguments ?? {};
      const profile = currentProfile();
      const serverId = profile?.id ?? (importedOpenApi ? "openapi" : "unknown");
      const serverName = profile?.name ?? importedOpenApi?.title ?? serverId;
      const executedAt = new Date().toISOString();
      const startedAt = process.hrtime.bigint();
      try {
        const result = connectedClient
          ? await connectedClient.callTool({ name: incoming.params.name, arguments: args })
          : await importedOpenApi!.callTool({ name: incoming.params.name, arguments: args });
        await recordToolCall(serverId, serverName, incoming.params.name, args, executedAt, startedAt, result);
        artifacts.capture(incoming.params.name, result);
        return result;
      } catch (error) {
        await recordToolCall(serverId, serverName, incoming.params.name, args, executedAt, startedAt, undefined, errorMessage(error));
        throw error;
      }
    });

    const cleanup = () => {
      void httpTransport.close();
      void bridge.close();
    };
    response.once("close", cleanup);
    try {
      await bridge.connect(httpTransport);
      await httpTransport.handleRequest(request, response, request.body);
    } catch (error) {
      cleanup();
      next(error);
    }
  });

  app.use("/reading-packs", express.static(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/resource_packs/ui")));
  app.use("/prompt-templates-ui", express.static(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/prompt_templates_ui")));
  app.use("/resource-browser", express.static(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/resource_browser/ui")));
  app.use("/tool-result-table", express.static(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/tool_result_table")));
  app.use(express.static(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public")));
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    console.error("HTTP request failed:", errorMessage(error));
    if (!response.headersSent) response.status(500).json({ error: "Internal server error" });
  });

  const server = app.listen(options.port, options.host, () => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : options.port;
    console.log(`MCP Connection Playground: http://${options.host}:${port}`);
    console.log(`Streamable HTTP MCP endpoint: http://${options.host}:${port}/mcp`);
  });

  const shutdown = () => {
    server.close();
    void client?.close();
    void playground.close();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

async function listAllTools(targetClient: Client): Promise<Awaited<ReturnType<Client["listTools"]>>["tools"]> {
  const tools: Awaited<ReturnType<Client["listTools"]>>["tools"] = [];
  let cursor: string | undefined;
  do {
    const page = await targetClient.listTools(cursor ? { cursor } : undefined);
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
