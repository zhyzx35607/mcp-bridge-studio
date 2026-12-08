import express, { type Express, type Router } from "express";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

export function createPromptTemplatesRouter(getClient: () => Client | undefined): Router {
  const router = express.Router();

  router.get("/", async (_request, response) => {
    const client = getClient();
    if (!client) {
      response.status(409).json({ error: "请先连接 MCP 服务器，再浏览提示词模板。" });
      return;
    }
    if (!client.getServerCapabilities()?.prompts) {
      response.status(501).json({ error: "当前 MCP 服务器未声明提示词能力（prompts），无法列举提示词模板。" });
      return;
    }

    try {
      const prompts: Awaited<ReturnType<Client["listPrompts"]>>["prompts"] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listPrompts(cursor ? { cursor } : undefined);
        prompts.push(...page.prompts);
        cursor = page.nextCursor;
      } while (cursor);
      response.json({ prompts });
    } catch (error) {
      response.status(502).json({ error: errorMessage(error) });
    }
  });

  router.post("/:name/get", async (request, response) => {
    const client = getClient();
    if (!client) {
      response.status(409).json({ error: "请先连接 MCP 服务器，再获取提示词内容。" });
      return;
    }
    if (!client.getServerCapabilities()?.prompts) {
      response.status(501).json({ error: "当前 MCP 服务器未声明提示词能力（prompts），无法读取提示词模板。" });
      return;
    }

    const supplied = request.body?.arguments;
    if (supplied !== undefined && !isStringRecord(supplied)) {
      response.status(400).json({ error: "参数必须是字符串键值组成的 JSON 对象。" });
      return;
    }

    try {
      const result = await client.getPrompt({
        name: request.params.name,
        ...(supplied ? { arguments: supplied } : {}),
      });
      response.json({ result });
    } catch (error) {
      response.status(502).json({ error: errorMessage(error) });
    }
  });

  return router;
}

export function mountPromptTemplates(app: Express, getClient: () => Client | undefined): void {
  const router = createPromptTemplatesRouter(getClient);
  app.use("/api/prompt-templates", router);
  app.use("/api/prompt-workbench", router);
  app.use("/api/prompts", router);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return typeof value === "object"
    && value !== null
    && !Array.isArray(value)
    && Object.values(value).every((item) => typeof item === "string");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
