import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import express, { type Express, type Router } from "express";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { ArtifactStore } from "../artifact_gallery/store.js";
import { ToolMediaResultStore } from "../tool_media_results/store.js";
import { generateToolSnippets } from "../tool_snippet_export/snippets.js";
import { generateCurlCommandExport } from "../curl_command_export/generator.js";
import type { ToolCallHistoryInput } from "../tool_call_history/store.js";

type ToolCallHistoryLogger = (call: ToolCallHistoryInput) => void | Promise<void>;

export type StdioProfile = {
  id: string;
  name: string;
  transport: "stdio";
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
};

export type HttpProfile = {
  id: string;
  name: string;
  transport: "http";
  url: string;
  headers?: Record<string, string>;
};

export type ConnectionProfile = StdioProfile | HttpProfile;
export type PublicConnectionProfile = Omit<StdioProfile, "env"> | Omit<HttpProfile, "headers">;

type Catalog = {
  tools: Awaited<ReturnType<Client["listTools"]>>["tools"];
  resources: Awaited<ReturnType<Client["listResources"]>>["resources"];
  resourceTemplates: Awaited<ReturnType<Client["listResourceTemplates"]>>["resourceTemplates"];
  prompts: Awaited<ReturnType<Client["listPrompts"]>>["prompts"];
};

type StoredProfiles = { profiles: ConnectionProfile[]; lastProfileId?: string };
type ActiveConnection = { client: Client; transport: StdioClientTransport | StreamableHTTPClientTransport; profile: ConnectionProfile };

const clientInfo = { name: "mcp-connection-playground", version: "1.0.0" };

export function createConnectionPlayground(storageDirectory = path.resolve(process.cwd(), ".tmp"), artifacts = new ArtifactStore(), media = new ToolMediaResultStore(), onToolCall?: ToolCallHistoryLogger): {
  router: Router;
  close: () => Promise<void>;
  getClient: () => Client | undefined;
  getProfileName: () => string | undefined;
  getActiveProfile: () => ConnectionProfile | undefined;
  getProfileReference: () => { id: string; name: string } | undefined;
  getConnectedClients: () => Array<{ profile: ConnectionProfile; client: Client }>;
  getProfiles: () => Promise<ConnectionProfile[]>;
  saveProfile: (value: unknown) => Promise<ConnectionProfile>;
  renameProfile: (id: string, name: string) => Promise<ConnectionProfile | undefined>;
  deleteProfile: (id: string) => Promise<boolean>;
  connectProfile: (value: unknown) => Promise<void>;
  connectSavedProfile: (id: string) => Promise<boolean>;
  connectProfileAdd: (value: unknown) => Promise<void>;
} {
  const router = express.Router();
  const profilesFile = path.join(storageDirectory, "connection-playground-profiles.json");
  let stored: StoredProfiles | undefined;
  let active: ActiveConnection | undefined;
  let activeProfile: ConnectionProfile | undefined;
  const sessions = new Map<string, ActiveConnection>();
  let connectionError: string | undefined;
  let catalog: Catalog = { tools: [], resources: [], resourceTemplates: [], prompts: [] };

  async function loadStored(): Promise<StoredProfiles> {
    if (stored) return stored;
    try {
      const parsed = JSON.parse(await readFile(profilesFile, "utf8")) as StoredProfiles;
      stored = { profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [], lastProfileId: parsed.lastProfileId };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      stored = { profiles: [] };
    }
    activeProfile = stored.profiles.find((profile) => profile.id === stored?.lastProfileId);
    return stored;
  }

  async function persist(): Promise<void> {
    const current = await loadStored();
    await mkdir(storageDirectory, { recursive: true });
    await writeFile(profilesFile, `${JSON.stringify(current, null, 2)}\n`, { mode: 0o600 });
  }

  async function saveProfile(value: unknown): Promise<ConnectionProfile> {
    const parsed = parseProfile(value);
    const current = await loadStored();
    const existing = current.profiles.find((item) => item.id === parsed.id);
    const profile = preserveOmittedSecrets(parsed, value, existing);
    current.profiles = [profile, ...current.profiles.filter((item) => item.id !== profile.id)];
    await persist();
    return profile;
  }

  async function renameProfile(id: string, name: string): Promise<ConnectionProfile | undefined> {
    const current = await loadStored();
    const profile = current.profiles.find((item) => item.id === id);
    if (!profile) return undefined;
    profile.name = name;
    for (const session of sessions.values()) {
      if (session.profile.id === id) session.profile.name = name;
    }
    if (activeProfile?.id === id) activeProfile.name = name;
    await persist();
    return profile;
  }

  async function deleteProfile(id: string): Promise<boolean> {
    const current = await loadStored();
    const index = current.profiles.findIndex((item) => item.id === id);
    if (index < 0) return false;
    current.profiles.splice(index, 1);
    if (current.lastProfileId === id) current.lastProfileId = current.profiles[0]?.id;
    const selected = sessions.get(id);
    if (selected) {
      sessions.delete(id);
      if (active === selected) {
        active = sessions.values().next().value;
        activeProfile = active?.profile;
        catalog = active ? await discover(active.client) : { tools: [], resources: [], resourceTemplates: [], prompts: [] };
      }
      await selected.client.close().catch(() => undefined);
      await selected.transport.close().catch(() => undefined);
    }
    if (activeProfile?.id === id) {
      activeProfile = active?.profile ?? current.profiles.find((profile) => profile.id === current.lastProfileId);
    }
    await persist();
    return true;
  }

  async function closeSession({ client, transport }: ActiveConnection): Promise<void> {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }

  async function closeAll(): Promise<void> {
    const previous = [...sessions.values()];
    sessions.clear();
    active = undefined;
    catalog = { tools: [], resources: [], resourceTemplates: [], prompts: [] };
    await Promise.all(previous.map(closeSession));
  }

  async function discover(client: Client): Promise<Catalog> {
    const capabilities = client.getServerCapabilities();
    const [tools, resources, resourceTemplates, prompts] = await Promise.all([
      capabilities?.tools ? listTools(client) : Promise.resolve([]),
      capabilities?.resources ? listResources(client) : Promise.resolve([]),
      capabilities?.resources ? listResourceTemplates(client) : Promise.resolve([]),
      capabilities?.prompts ? listPrompts(client) : Promise.resolve([]),
    ]);
    return { tools, resources, resourceTemplates, prompts };
  }

  async function listTools(client: Client) {
    const tools: Awaited<ReturnType<Client["listTools"]>>["tools"] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined);
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    return tools;
  }

  async function listResources(client: Client) {
    const resources: Awaited<ReturnType<Client["listResources"]>>["resources"] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listResources(cursor ? { cursor } : undefined);
      resources.push(...page.resources);
      cursor = page.nextCursor;
    } while (cursor);
    return resources;
  }

  async function listResourceTemplates(client: Client) {
    const templates: Awaited<ReturnType<Client["listResourceTemplates"]>>["resourceTemplates"] = [];
    let cursor: string | undefined;
    do {
      let page: Awaited<ReturnType<Client["listResourceTemplates"]>>;
      try {
        page = await client.listResourceTemplates(cursor ? { cursor } : undefined);
      } catch (error) {
        if (templates.length === 0 && isMethodNotFound(error)) return templates;
        throw error;
      }
      templates.push(...page.resourceTemplates);
      cursor = page.nextCursor;
    } while (cursor);
    return templates;
  }

  async function listPrompts(client: Client) {
    const prompts: Awaited<ReturnType<Client["listPrompts"]>>["prompts"] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listPrompts(cursor ? { cursor } : undefined);
      prompts.push(...page.prompts);
      cursor = page.nextCursor;
    } while (cursor);
    return prompts;
  }

  async function connect(
    profile: ConnectionProfile,
    keepExisting = false,
    beforeActivate?: () => Promise<void>,
  ): Promise<void> {
    const client = new Client(clientInfo);
    const transport = profile.transport === "stdio"
      ? new StdioClientTransport({ command: profile.command, args: profile.args, env: profile.env, cwd: profile.cwd, stderr: "inherit" })
      : new StreamableHTTPClientTransport(new URL(profile.url), { requestInit: profile.headers ? { headers: profile.headers } : undefined });
    try {
      await client.connect(transport);
      const found = await discover(client);
      const connected = { client, transport, profile };

      await beforeActivate?.();

      if (keepExisting) {
        const previous = sessions.get(profile.id);
        const shouldActivate = !active || active === previous;
        sessions.set(profile.id, connected);
        if (shouldActivate) {
          active = connected;
          activeProfile = profile;
          catalog = found;
        }
        if (previous) await closeSession(previous);
      } else {
        const previous = [...sessions.values()];
        sessions.clear();
        sessions.set(profile.id, connected);
        active = connected;
        activeProfile = profile;
        catalog = found;
        await Promise.all(previous.map(closeSession));
      }
      connectionError = undefined;
    } catch (error) {
      await closeSession({ client, transport, profile });
      connectionError = errorMessage(error);
      throw error;
    }
  }

  async function getState() {
    await loadStored();
    if (active) catalog = await discover(active.client);
    return {
      connected: Boolean(active),
      profile: toPublicConnectionProfile(active?.profile ?? activeProfile),
      sessions: [...sessions.values()].map(({ profile }) => ({ id: profile.id, name: profile.name })),
      tools: catalog.tools,
      resources: catalog.resources,
      resourceTemplates: catalog.resourceTemplates,
      prompts: catalog.prompts,
      supportsPrompts: Boolean(active?.client.getServerCapabilities()?.prompts),
      ...(connectionError ? { error: connectionError } : {}),
    };
  }

  async function connectProfile(value: unknown): Promise<void> {
    const parsed = parseProfile(value);
    const current = await loadStored();
    const existing = current.profiles.find((item) => item.id === parsed.id);
    const profile = preserveOmittedSecrets(parsed, value, existing);
    current.profiles = [profile, ...current.profiles.filter((item) => item.id !== profile.id)];
    await persist();
    await connectAndRememberSelection(profile, current);
  }

  async function connectSavedProfile(id: string): Promise<boolean> {
    const current = await loadStored();
    const profile = current.profiles.find((item) => item.id === id);
    if (!profile) return false;
    await connectAndRememberSelection(profile, current);
    return true;
  }

  async function connectAndRememberSelection(profile: ConnectionProfile, current: StoredProfiles): Promise<void> {
    const previousLastProfileId = current.lastProfileId;
    await connect(profile, false, async () => {
      current.lastProfileId = profile.id;
      try {
        await persist();
      } catch (error) {
        current.lastProfileId = previousLastProfileId;
        throw error;
      }
    });
  }

  async function connectProfileAdd(value: unknown): Promise<void> {
    const parsed = parseProfile(value);
    const current = await loadStored();
    const existing = current.profiles.find((item) => item.id === parsed.id);
    const profile = preserveOmittedSecrets(parsed, value, existing);
    current.profiles = [profile, ...current.profiles.filter((item) => item.id !== profile.id)];
    await persist();
    await connect(profile, true);
  }

  router.get("/state", async (_request, response) => {
    try { response.json(await getState()); }
    catch (error) { response.status(500).json({ error: errorMessage(error) }); }
  });

  router.get("/profiles", async (_request, response) => {
    try { response.json({ profiles: (await loadStored()).profiles.map(toPublicConnectionProfile) }); }
    catch (error) { response.status(500).json({ error: errorMessage(error) }); }
  });

  router.post("/profiles", async (request, response) => {
    try {
      const profile = await saveProfile(request.body?.profile);
      response.json({ profile: toPublicConnectionProfile(profile) });
    } catch (error) { response.status(400).json({ error: errorMessage(error) }); }
  });

  router.post("/connect", async (request, response) => {
    try {
      await connectProfile(request.body?.profile);
      response.json({ state: await getState() });
    } catch (error) {
      response.status(502).json({ error: errorMessage(error), state: await getState() });
    }
  });

  router.post("/connect/add", async (request, response) => {
    try {
      await connectProfileAdd(request.body?.profile);
      response.json({ state: await getState() });
    } catch (error) {
      response.status(502).json({ error: errorMessage(error), state: await getState() });
    }
  });

  router.get("/sessions", async (_request, response) => {
    try {
      const connected = await Promise.all([...sessions.values()].map(async ({ profile, client }) => ({
        id: profile.id,
        name: profile.name,
        toolsCount: (await client.listTools().catch(() => ({ tools: [] }))).tools.length,
      })));
      response.json({ sessions: connected, activeId: active?.profile.id });
    } catch (error) { response.status(500).json({ error: errorMessage(error) }); }
  });

  router.post("/select/:id", async (request, response) => {
    const selected = sessions.get(request.params.id);
    if (!selected) {
      response.status(404).json({ error: "That MCP session is not connected." });
      return;
    }
    active = selected;
    activeProfile = selected.profile;
    catalog = await discover(selected.client);
    response.json({ state: await getState() });
  });

  router.post("/disconnect/:id", async (request, response) => {
    const selected = sessions.get(request.params.id);
    if (selected) {
      sessions.delete(request.params.id);
      if (active === selected) {
        active = sessions.values().next().value;
        activeProfile = active?.profile;
        catalog = active ? await discover(active.client) : { tools: [], resources: [], resourceTemplates: [], prompts: [] };
      }
      await selected.client.close().catch(() => undefined);
      await selected.transport.close().catch(() => undefined);
    }
    response.json({ state: await getState() });
  });

  router.post("/reconnect", async (_request, response) => {
    try {
      const current = await loadStored();
      const profile = current.profiles.find((item) => item.id === current.lastProfileId);
      if (!profile) {
        response.status(400).json({ error: "Save or connect a profile before reconnecting." });
        return;
      }
      await connect(profile);
      response.json({ state: await getState() });
    } catch (error) {
      response.status(502).json({ error: errorMessage(error), state: await getState() });
    }
  });

  router.post("/disconnect", async (_request, response) => {
    await closeAll();
    connectionError = undefined;
    response.json({ state: await getState() });
  });

  router.post("/resources/read", async (request, response) => {
    if (!active) {
      response.status(409).json({ error: "Connect to an MCP server before reading a resource." });
      return;
    }
    const uri = request.body?.uri;
    if (typeof uri !== "string" || !uri) {
      response.status(400).json({ error: "uri must be a non-empty string" });
      return;
    }
    const jsonRpc = { jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri } };
    const start = process.hrtime.bigint();
    try {
      const result = await active.client.readResource({ uri });
      const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
      response.json({ result, durationMs: Math.round(durationMs * 100) / 100, request: jsonRpc });
    } catch (error) {
      const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
      response.status(502).json({ error: errorMessage(error), durationMs: Math.round(durationMs * 100) / 100, request: jsonRpc });
    }
  });

  router.post("/tools/:name/call", async (request, response) => {
    if (!active) {
      response.status(409).json({ error: "Connect to an MCP server before running a tool." });
      return;
    }
    const connection = active;
    const supplied = request.body?.arguments;
    if (supplied !== undefined && (typeof supplied !== "object" || supplied === null || Array.isArray(supplied))) {
      response.status(400).json({ error: "arguments must be a JSON object" });
      return;
    }
    const name = request.params.name;
    const args = supplied ?? {};
    const jsonRpc = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } };
    const executedAt = new Date().toISOString();
    const start = process.hrtime.bigint();
    try {
      const result = await connection.client.callTool({ name, arguments: args });
      const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
      await logToolCall(onToolCall, {
        serverId: connection.profile.id,
        serverName: connection.profile.name,
        toolName: name,
        arguments: args as Record<string, unknown>,
        result,
        durationMs,
        executedAt,
      });
      response.json({
        result,
        durationMs: Math.round(durationMs * 100) / 100,
        request: jsonRpc,
        artifacts: artifacts.capture(name, result),
        media: media.capture(name, result),
        ...(result.isError === true
          ? {}
          : { snippets: generateToolSnippets(name, args as Record<string, unknown>, connection.profile) }),
        ...(result.isError === true
          ? {}
          : { curlExport: generateCurlCommandExport(name, args as Record<string, unknown>, result, connection.profile) }),
      });
    } catch (error) {
      const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
      await logToolCall(onToolCall, {
        serverId: connection.profile.id,
        serverName: connection.profile.name,
        toolName: name,
        arguments: args as Record<string, unknown>,
        error: errorMessage(error),
        durationMs,
        executedAt,
      });
      response.status(502).json({ error: errorMessage(error), durationMs: Math.round(durationMs * 100) / 100, request: jsonRpc });
    }
  });

  return {
    router,
    getClient: () => active?.client,
    getProfileName: () => active ? activeProfile?.name : undefined,
    getActiveProfile: () => active?.profile,
    getProfileReference: () => active && activeProfile ? { id: activeProfile.id, name: activeProfile.name } : undefined,
    getConnectedClients: () => [...sessions.values()].map(({ profile, client }) => ({ profile, client })),
    getProfiles: async () => (await loadStored()).profiles,
    saveProfile,
    renameProfile,
    deleteProfile,
    connectProfile,
    connectSavedProfile,
    connectProfileAdd,
    close: async () => { await closeAll(); },
  };
}

export function mountConnectionPlayground(app: Express, storageDirectory?: string, artifacts = new ArtifactStore(), media = new ToolMediaResultStore(), onToolCall?: ToolCallHistoryLogger): {
  close: () => Promise<void>;
  getClient: () => Client | undefined;
  getProfileName: () => string | undefined;
  getActiveProfile: () => ConnectionProfile | undefined;
  getProfileReference: () => { id: string; name: string } | undefined;
  getConnectedClients: () => Array<{ profile: ConnectionProfile; client: Client }>;
  getProfiles: () => Promise<ConnectionProfile[]>;
  saveProfile: (value: unknown) => Promise<ConnectionProfile>;
  renameProfile: (id: string, name: string) => Promise<ConnectionProfile | undefined>;
  deleteProfile: (id: string) => Promise<boolean>;
  connectProfile: (value: unknown) => Promise<void>;
  connectSavedProfile: (id: string) => Promise<boolean>;
  connectProfileAdd: (value: unknown) => Promise<void>;
} {
  const playground = createConnectionPlayground(storageDirectory, artifacts, media, onToolCall);
  app.use("/api/playground", playground.router);
  return {
    close: playground.close,
    getClient: playground.getClient,
    getProfileName: playground.getProfileName,
    getActiveProfile: playground.getActiveProfile,
    getProfileReference: playground.getProfileReference,
    getConnectedClients: playground.getConnectedClients,
    getProfiles: playground.getProfiles,
    saveProfile: playground.saveProfile,
    renameProfile: playground.renameProfile,
    deleteProfile: playground.deleteProfile,
    connectProfile: playground.connectProfile,
    connectSavedProfile: playground.connectSavedProfile,
    connectProfileAdd: playground.connectProfileAdd,
  };
}

async function logToolCall(onToolCall: ToolCallHistoryLogger | undefined, call: ToolCallHistoryInput): Promise<void> {
  if (!onToolCall) return;
  try {
    await onToolCall(call);
  } catch (error) {
    console.error("Failed to save tool call history:", errorMessage(error));
  }
}

function parseProfile(value: unknown): ConnectionProfile {
  if (!isRecord(value)) throw new Error("profile must be an object");
  const name = typeof value.name === "string" && value.name.trim() ? value.name.trim() : "MCP server";
  const id = typeof value.id === "string" && value.id ? value.id : randomUUID();
  if (value.transport === "stdio") {
    if (typeof value.command !== "string" || !value.command.trim()) throw new Error("stdio profiles need a command");
    const args = value.args === undefined ? [] : value.args;
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) throw new Error("args must be a list of strings");
    if (value.cwd !== undefined && (typeof value.cwd !== "string" || !value.cwd.trim())) throw new Error("cwd must be a non-empty path");
    const env = value.env === undefined ? undefined : stringRecord(value.env, "env");
    if (env && Object.entries(env).some(([key, entry]) => !key || key.includes("=") || key.includes("\0") || entry.includes("\0"))) {
      throw new Error("env contains an invalid environment variable");
    }
    return {
      id,
      name,
      transport: "stdio",
      command: value.command,
      args,
      ...(env && Object.keys(env).length > 0 ? { env } : {}),
      ...(typeof value.cwd === "string" ? { cwd: value.cwd } : {}),
    };
  }
  if (value.transport === "http") {
    if (typeof value.url !== "string") throw new Error("HTTP profiles need a URL");
    let url: URL;
    try { url = new URL(value.url); } catch { throw new Error("Enter a valid HTTP MCP endpoint URL"); }
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("HTTP profiles must use http or https");
    if (url.username || url.password) throw new Error("Credentials in endpoint URLs are not saved; remove them before connecting.");
    const headers = value.headers === undefined ? undefined : stringRecord(value.headers, "headers");
    if (headers) {
      const seenNames = new Set<string>();
      for (const [headerName, headerValue] of Object.entries(headers)) {
        const lowerName = headerName.toLowerCase();
        if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(headerName) || /[\r\n]/.test(headerValue) || seenNames.has(lowerName)) {
          throw new Error("headers contains an invalid or duplicate request header");
        }
        seenNames.add(lowerName);
      }
    }
    return { id, name, transport: "http", url: url.toString(), ...(headers && Object.keys(headers).length > 0 ? { headers } : {}) };
  }
  throw new Error("transport must be stdio or http");
}

export function toPublicConnectionProfile(profile: ConnectionProfile | undefined): PublicConnectionProfile | undefined {
  if (!profile) return undefined;
  if (profile.transport === "stdio") {
    const { env: _env, ...publicProfile } = profile;
    return publicProfile;
  }
  const { headers: _headers, ...publicProfile } = profile;
  return publicProfile;
}

function preserveOmittedSecrets(
  profile: ConnectionProfile,
  input: unknown,
  existing: ConnectionProfile | undefined,
): ConnectionProfile {
  if (!isRecord(input) || !existing || existing.transport !== profile.transport) return profile;
  if (profile.transport === "stdio" && existing.transport === "stdio" && !Object.hasOwn(input, "env") && existing.env) {
    return { ...profile, env: existing.env };
  }
  if (profile.transport === "http" && existing.transport === "http" && !Object.hasOwn(input, "headers") && existing.headers) {
    return { ...profile, headers: existing.headers };
  }
  return profile;
}

function stringRecord(value: unknown, fieldName: string): Record<string, string> {
  if (!isRecord(value) || !Object.values(value).every((entry) => typeof entry === "string")) {
    throw new Error(`${fieldName} must be an object with string values`);
  }
  return Object.fromEntries(Object.entries(value) as Array<[string, string]>);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMethodNotFound(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && error.code === ErrorCode.MethodNotFound;
}
