import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import express, { type Express, type Router } from "express";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { renderReadingPackHtml, renderReadingPackMarkdown, type ReadingPack, type ReadingPackSection } from "./exports.js";

type StoredPacks = { packs: ReadingPack[] };
const readableApplicationMimeTypes = [
  "application/markdown",
  "application/x-markdown",
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/javascript",
  "application/x-javascript",
  "application/sql",
  "application/graphql",
];

export function createResourcePacksRouter(
  getClient: () => Client | undefined,
  storageDirectory = path.resolve(process.cwd(), ".tmp"),
  getConnectedServerName: () => string | undefined = () => undefined,
): Router {
  const router = express.Router();
  const packsFile = path.join(storageDirectory, "resource-packs.json");
  let stored: StoredPacks | undefined;

  async function loadPacks(): Promise<StoredPacks> {
    if (stored) return stored;
    try {
      const parsed = JSON.parse(await readFile(packsFile, "utf8")) as StoredPacks;
      stored = { packs: Array.isArray(parsed.packs) ? parsed.packs : [] };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      stored = { packs: [] };
    }
    return stored;
  }

  async function savePacks(): Promise<void> {
    await mkdir(storageDirectory, { recursive: true });
    await writeFile(packsFile, `${JSON.stringify(await loadPacks(), null, 2)}\n`, { mode: 0o600 });
  }

  router.get("/catalog", async (_request, response) => {
    const client = getClient();
    if (!client) {
      response.json({ connected: false, serverName: null, resources: [] });
      return;
    }
    try {
      const listed = await client.listResources();
      const resources = listed.resources.filter((resource) => isReadableMimeType(resource.mimeType)).map((resource) => ({
        uri: resource.uri,
        name: resource.name,
        description: resource.description ?? "",
        mimeType: resource.mimeType ?? "text/plain",
      }));
      response.json({ connected: true, serverName: serverName(client, getConnectedServerName), resources });
    } catch (error) {
      response.status(502).json({ error: errorMessage(error) });
    }
  });

  router.post("/read", async (request, response) => {
    const client = getClient();
    if (!client) {
      response.status(409).json({ error: "读取资源前请先连接 MCP 服务器。" });
      return;
    }
    const uri = request.body?.uri;
    if (typeof uri !== "string" || !uri) {
      response.status(400).json({ error: "资源 URI 必须是非空字符串。" });
      return;
    }
    try {
      const { resources } = await client.listResources();
      const resource = resources.find((candidate) => candidate.uri === uri);
      if (!resource) {
        response.status(404).json({ error: "已连接服务器的目录中没有此资源。" });
        return;
      }
      if (!isReadableMimeType(resource.mimeType)) {
        response.status(415).json({ error: "阅读包目前支持文本和 Markdown 资源。" });
        return;
      }
      const result = await client.readResource({ uri });
      const contents = result.contents.flatMap((content) =>
        "text" in content ? [{ text: content.text, mimeType: content.mimeType }] : [],
      );
      if (!contents.length) {
        response.status(415).json({ error: "此资源未返回文本内容。" });
        return;
      }
      const mimeType = contents.find((content) => content.mimeType)?.mimeType ?? resource.mimeType ?? "text/plain";
      if (!isReadableMimeType(mimeType)) {
        response.status(415).json({ error: "阅读包目前支持文本和 Markdown 资源。" });
        return;
      }
      response.json({
        uri: resource.uri,
        name: resource.name,
        description: resource.description ?? "",
        mimeType,
        text: contents.map((content) => content.text).join("\n\n"),
        serverName: serverName(client, getConnectedServerName),
      });
    } catch (error) {
      response.status(502).json({ error: errorMessage(error) });
    }
  });

  router.get("/", async (_request, response) => {
    try {
      response.json(await loadPacks());
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  router.post("/", async (request, response) => {
    try {
      const pack = parsePack(request.body?.pack);
      const current = await loadPacks();
      const existingIndex = current.packs.findIndex((candidate) => candidate.id === pack.id);
      if (existingIndex === -1) current.packs.unshift(pack);
      else current.packs[existingIndex] = pack;
      await savePacks();
      response.json({ pack });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  router.get("/export/:id", async (request, response) => {
    try {
      const pack = (await loadPacks()).packs.find((candidate) => candidate.id === request.params.id);
      if (!pack) {
        response.status(404).json({ error: "未找到阅读包。" });
        return;
      }
      const format = request.query.format;
      if (format !== "html" && format !== "markdown") {
        response.status(400).json({ error: "格式参数必须为 html 或 markdown。" });
        return;
      }
      const filename = filenameFor(pack.title);
      if (format === "html") {
        response.type("html").attachment(`${filename}.html`).send(renderReadingPackHtml(pack));
      } else {
        response.type("text/markdown").attachment(`${filename}.md`).send(renderReadingPackMarkdown(pack));
      }
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  return router;
}

export function mountResourcePacks(
  app: Express,
  getClient: () => Client | undefined,
  storageDirectory?: string,
  getConnectedServerName?: () => string | undefined,
): void {
  app.use("/api/resource-packs", createResourcePacksRouter(getClient, storageDirectory, getConnectedServerName));
}

function parsePack(value: unknown): ReadingPack {
  if (!isRecord(value)) throw new Error("阅读包数据必须是对象。");
  const title = typeof value.title === "string" ? value.title.trim() : "";
  if (!title) throw new Error("请填写阅读包标题。");
  if (!Array.isArray(value.sections) || !value.sections.length) throw new Error("请至少添加一个资源分区。");
  const sections = value.sections.map((section: unknown): ReadingPackSection => {
    if (!isRecord(section)) throw new Error("每个分区都必须是对象。");
    const uri = stringField(section.uri, "分区 URI");
    const sectionTitle = stringField(section.title, "分区标题");
    const text = typeof section.text === "string" ? section.text : "";
    const mimeType = typeof section.mimeType === "string" ? section.mimeType : "text/plain";
    if (!isReadableMimeType(mimeType)) throw new Error("阅读包目前支持文本和 Markdown 资源。");
    return {
      uri,
      title: sectionTitle,
      serverName: typeof section.serverName === "string" && section.serverName.trim() ? section.serverName.trim() : "MCP 服务器",
      mimeType,
      text,
    };
  });
  const id = typeof value.id === "string" && value.id.trim() ? value.id.trim() : randomUUID();
  return { id, title, sections };
}

function isReadableMimeType(mimeType: string | undefined): boolean {
  if (!mimeType?.trim()) return true;
  const normalized = mimeType.split(";", 1)[0]!.trim().toLowerCase();
  return normalized.startsWith("text/") || readableApplicationMimeTypes.includes(normalized);
}

function serverName(client: Client, getConnectedServerName: () => string | undefined): string {
  return getConnectedServerName()?.trim() || client.getServerVersion()?.name || "MCP 服务器";
}

function stringField(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label}必须是非空字符串。`);
  return value.trim();
}

function filenameFor(title: string): string {
  return title.normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").toLowerCase() || "阅读包";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
