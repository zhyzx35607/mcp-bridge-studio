import express, { type Express, type Router } from "express";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UriTemplate } from "@modelcontextprotocol/sdk/shared/uriTemplate.js";

type ConnectedServer = {
  profile: { id: string; name: string };
  client: Client;
};

export function createResourceBrowser(getConnectedClients: () => ConnectedServer[]): Router {
  const router = express.Router();

  router.get("/catalog", async (_request, response) => {
    const servers = await Promise.all(getConnectedClients().map(async ({ profile, client }) => {
      const supportsResources = Boolean(client.getServerCapabilities()?.resources);
      if (!supportsResources) {
        return {
          id: profile.id,
          name: profile.name,
          resources: [],
          resourceTemplates: [],
          error: "服务器未声明资源能力，无法列出或读取资源。",
        };
      }
      const [resources, templates] = await Promise.allSettled([
        listResources(client),
        listResourceTemplates(client),
      ]);
      const errors = [
        resources.status === "rejected" ? `资源列表读取失败：${errorMessage(resources.reason)}` : "",
        templates.status === "rejected" ? `资源模板读取失败：${errorMessage(templates.reason)}` : "",
      ].filter(Boolean);
      return {
        id: profile.id,
        name: profile.name,
        resources: resources.status === "fulfilled" ? resources.value : [],
        resourceTemplates: templates.status === "fulfilled" ? templates.value : [],
        ...(errors.length ? { error: errors.join("\n") } : {}),
      };
    }));
    response.json({ servers });
  });

  router.post("/read", async (request, response) => {
    const { serverId, uriTemplate, parameters } = request.body ?? {};
    if (typeof serverId !== "string" || !serverId) {
      response.status(400).json({ error: "请选择已连接的 MCP 服务器。" });
      return;
    }
    const server = getConnectedClients().find(({ profile }) => profile.id === serverId);
    if (!server) {
      response.status(409).json({ error: "该服务器尚未连接，请重新连接后再打开资源。" });
      return;
    }
    if (!server.client.getServerCapabilities()?.resources) {
      response.status(409).json({ error: "该服务器未声明资源能力，无法读取资源。" });
      return;
    }

    let uri: string;
    try {
      if (uriTemplate !== undefined) {
        if (typeof uriTemplate !== "string" || !uriTemplate.trim()) {
          throw new Error("资源模板地址不能为空。");
        }
        if (typeof parameters !== "object" || parameters === null || Array.isArray(parameters)
          || Object.values(parameters).some((value) => typeof value !== "string")) {
          throw new Error("请使用文本填写资源模板参数。");
        }
        const values = parameters as Record<string, string>;
        for (const parameter of templateParameters(uriTemplate)) {
          if (parameter.required && !values[parameter.name]?.trim()) {
            throw new Error(`请填写参数“${parameter.name}”。`);
          }
        }
        uri = new UriTemplate(uriTemplate).expand(Object.fromEntries(
          Object.entries(values).filter(([, value]) => value !== ""),
        ));
      } else {
        uri = request.body?.uri;
        if (typeof uri !== "string" || !uri.trim()) throw new Error("资源地址不能为空。");
      }
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
      return;
    }

    const started = performance.now();
    try {
      const result = await server.client.readResource({ uri });
      response.json({
        server: { id: server.profile.id, name: server.profile.name },
        uri,
        result,
        durationMs: Math.round((performance.now() - started) * 100) / 100,
      });
    } catch (error) {
      response.status(502).json({ error: `资源读取失败：${errorMessage(error)}` });
    }
  });

  return router;
}

export function mountResourceBrowser(app: Express, getConnectedClients: () => ConnectedServer[]): void {
  app.use("/api/resource-browser", createResourceBrowser(getConnectedClients));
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
  const templates: Array<Awaited<ReturnType<Client["listResourceTemplates"]>>["resourceTemplates"][number] & {
    parameters: Array<{ name: string; required: boolean }>;
  }> = [];
  let cursor: string | undefined;
  do {
    const page = await client.listResourceTemplates(cursor ? { cursor } : undefined);
    templates.push(...page.resourceTemplates.map((template) => ({
      ...template,
      parameters: templateParameters(template.uriTemplate),
    })));
    cursor = page.nextCursor;
  } while (cursor);
  return templates;
}

function templateParameters(uriTemplate: string): Array<{ name: string; required: boolean }> {
  const requiredNames = new Set<string>();
  for (const [, expression] of uriTemplate.matchAll(/\{([^}]+)\}/g)) {
    if (expression!.startsWith("?") || expression!.startsWith("&")) continue;
    for (const name of expression!.replace(/^[+#./;]/, "").split(",")) {
      requiredNames.add(name.replace(/[:*].*$/, ""));
    }
  }
  return new UriTemplate(uriTemplate).variableNames.map((name) => ({ name, required: requiredNames.has(name) }));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
