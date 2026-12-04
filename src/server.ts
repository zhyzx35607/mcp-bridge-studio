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
  validateRecipe,
  type RecipeDefinition,
} from "./tool_recipes/recipe.js";
import { mountConnectionPlayground } from "./connection_playground/router.js";
import { mountResourcePacks } from "./resource_packs/router.js";
import { ArtifactStore } from "./artifact_gallery/store.js";
import { importOpenApi, type OpenApiImporter } from "./openapi_import/importer.js";
import { mountResourceReader } from "./resource_reader/router.js";

const require = createRequire(import.meta.url);
const version = "1.0.0";

type Options = {
  command?: string;
  args: string[];
  cwd?: string;
  openApiSource?: string;
  host: string;
  port: number;
};

function parseOptions(argv: string[]): Options {
  let command: string | undefined;
  let args: string[] = [];
  let cwd: string | undefined;
  let openApiSource: string | undefined;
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
      console.log(`MCP Connection Playground and Local HTTP Bridge\n\nUsage:\n  npm run dev [-- --port 3000]\n  npm run dev -- --demo [directory] [--port 3000]\n  npm run dev -- --command <executable> [--arg <value> ...] [--port 3000]\n  mcp-bridge import-openapi <file-or-url> --serve [--port 7331]\n\nThe playground starts without an upstream server; connect from the browser. The filesystem demo is restricted to the selected directory. HOST defaults to 127.0.0.1.`);
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${option}`);
    }
  }

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("PORT/--port must be an integer from 0 to 65535");
  }
  return { command, args, cwd, openApiSource, host, port };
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
    const { tools } = await client.listTools();
    console.log(`Connected to MCP server; discovered ${tools.length} tool(s).`);
  }

  const app = express();
  app.use(express.json({ limit: "20mb" }));
  const artifacts = new ArtifactStore();
  const playground = mountConnectionPlayground(app, undefined, artifacts);
  const openApiClient = (): Client | undefined => importedOpenApi ? {
    listTools: async () => ({ tools: importedOpenApi!.tools }),
    callTool: (input: CallToolRequest["params"]) => importedOpenApi!.callTool({ name: input.name, arguments: input.arguments }),
  } as unknown as Client : undefined;
  const currentClient = () => importedOpenApi ? openApiClient() : client ?? playground.getClient();

  app.post("/api/openapi/preview", async (request, response) => {
    const source = request.body?.source;
    if (typeof source !== "string" || source.length === 0) {
      response.status(400).json({ error: "source must contain an OpenAPI document or URL" });
      return;
    }
    try {
      const importer = await importOpenApi(source, typeof request.body?.filename === "string" ? request.body.filename : undefined);
      response.json({ operations: importer.operations.map((operation) => ({
        name: operation.name,
        group: operation.group,
        method: operation.method,
        path: operation.path,
        description: operation.description || operation.summary,
        inputSchema: operation.inputSchema,
      })) });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/openapi/try", async (request, response) => {
    const source = request.body?.source;
    const name = request.body?.operation;
    const args = request.body?.arguments ?? {};
    if (typeof source !== "string" || typeof name !== "string" || !isRecord(args)) {
      response.status(400).json({ error: "source, operation, and an arguments object are required" });
      return;
    }
    try {
      const importer = await importOpenApi(source, typeof request.body?.filename === "string" ? request.body.filename : undefined);
      response.json(await importer.tryTool({ name, arguments: args }));
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/openapi/launch", async (request, response) => {
    const source = request.body?.source;
    if (typeof source !== "string" || source.length === 0) {
      response.status(400).json({ error: "source must contain an OpenAPI document or URL" });
      return;
    }
    try {
      importedOpenApi = await importOpenApi(source, typeof request.body?.filename === "string" ? request.body.filename : undefined);
      response.json({ tools: importedOpenApi.tools });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });
  mountResourceReader(app, () => playground.getClient() ?? client);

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
      response.status(503).json({ error: "Connect an MCP server in the playground first." });
      return;
    }
    try {
      response.json(await connectedClient.listTools());
    } catch (error) {
      response.status(502).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/tools/:name", async (request, response) => {
    const supplied = request.body?.arguments;
    if (supplied !== undefined && (typeof supplied !== "object" || supplied === null || Array.isArray(supplied))) {
      response.status(400).json({ error: "arguments must be a JSON object" });
      return;
    }
    const connectedClient = currentClient();
    if (!connectedClient) {
      response.status(503).json({ error: "Connect an MCP server in the playground first." });
      return;
    }
    try {
      const result = await connectedClient.callTool({ name: request.params.name, arguments: supplied ?? {} });
      response.json({ ...result, artifacts: artifacts.capture(request.params.name, result) });
    } catch (error) {
      response.status(502).json({ error: errorMessage(error) });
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
    try {
      const result = await connectedClient.callTool({ name: step.tool, arguments: argumentsObject });
      const callArtifacts = artifacts.capture(step.tool, result);
      response.json({
        arguments: argumentsObject,
        result,
        artifacts: callArtifacts,
        workflowSummary: summarizeWorkflow(workflow),
      });
    } catch (error) {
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
      recipe = validateRecipe(request.body?.recipe);
      stepId = request.body?.stepId;
      inputs = request.body?.inputs ?? {};
      priorResults = request.body?.priorResults ?? {};
      if (typeof stepId !== "string") throw new RecipeValidationError("stepId must identify a step in the recipe.");
      if (!isRecord(inputs) || !isRecord(priorResults)) {
        throw new RecipeValidationError("inputs and priorResults must be JSON objects.");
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
      response.status(409).json({ error: "Connect to an MCP server before running a recipe." });
      return;
    }
    const requestExample = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: step.tool, arguments: argumentsObject },
    };
    const start = process.hrtime.bigint();
    try {
      const result = await connectedClient.callTool({ name: step.tool, arguments: argumentsObject });
      const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
      response.json({
        arguments: argumentsObject,
        result,
        durationMs: Math.round(durationMs * 100) / 100,
        request: requestExample,
        artifacts: artifacts.capture(step.tool, result),
      });
    } catch (error) {
      response.status(502).json({ error: errorMessage(error), request: requestExample });
    }
  });

  app.all("/mcp", async (request, response, next) => {
    const connectedClient = currentClient();
    if (!connectedClient) {
      response.status(503).json({ error: "Connect an MCP server in the playground first." });
      return;
    }
    const bridge = new Server({ name: "mcp-tool-explorer-http", version }, { capabilities: { tools: {} } });
    const httpTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    bridge.setRequestHandler(ListToolsRequestSchema, async (incoming) => {
      return connectedClient.listTools(incoming.params?.cursor ? { cursor: incoming.params.cursor } : undefined);
    });
    bridge.setRequestHandler(CallToolRequestSchema, async (incoming) => {
      const result = await connectedClient.callTool({
        name: incoming.params.name,
        arguments: incoming.params.arguments ?? {},
      });
      artifacts.capture(incoming.params.name, result);
      return result;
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
