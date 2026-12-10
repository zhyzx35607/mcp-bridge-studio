import type { Express } from "express";
import type { ToolCallHistoryEntry, ToolCallHistoryStore } from "../tool_call_history/store.js";

function queryValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function text(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function short(value: unknown, limit: number): string {
  const valueText = text(value).replace(/\s+/g, " ").trim();
  return valueText.length > limit ? `${valueText.slice(0, limit - 1)}…` : valueText;
}

function resultSummary(call: ToolCallHistoryEntry): string {
  if (call.error) return short(call.error, 240);
  const result = call.result;
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const record = result as Record<string, unknown>;
    if (Array.isArray(record.content)) {
      const items = record.content.filter((item): item is Record<string, unknown> =>
        item !== null && typeof item === "object" && !Array.isArray(item));
      const content = items
        .map((item) => typeof item.text === "string" ? item.text : undefined)
        .filter((item): item is string => item !== undefined && item.trim().length > 0)
        .join(" ");
      const mediaTypes = [...new Set(items
        .map((item) => item.type)
        .filter((type): type is string => typeof type === "string" && type !== "text"))];
      const mediaSummary = mediaTypes.map((type) => ({ image: "图片", audio: "音频", resource: "资源" })[type] ?? type);
      if (content || mediaSummary.length) return short([content, ...mediaSummary].filter(Boolean).join(" · "), 240);
    }
    if (record.structuredContent !== undefined) return short(record.structuredContent, 240);
  }
  return result === undefined ? "没有返回结果" : short(result, 240);
}

/** Mounts the searchable history feed used by the call-history workspace view. */
export function mountCallHistorySearch(app: Express, history: ToolCallHistoryStore): void {
  app.get("/api/call-history-search", async (request, response) => {
    try {
      const server = queryValue(request.query.server)?.toLocaleLowerCase();
      const tool = queryValue(request.query.tool)?.toLocaleLowerCase();
      const keyword = queryValue(request.query.q);
      const from = queryValue(request.query.from);
      const to = queryValue(request.query.to);
      const calls = await history.list({ from, to, q: keyword });
      const matches = calls.filter((call) => {
        const serverMatches = !server || `${call.serverName} ${call.serverId}`.toLocaleLowerCase().includes(server);
        const toolMatches = !tool || call.toolName.toLocaleLowerCase().includes(tool);
        return serverMatches && toolMatches;
      });
      response.json({
        calls: matches.map((call) => ({
          ...call,
          argumentsSummary: Object.keys(call.arguments).length ? short(call.arguments, 200) : "无参数",
          resultSummary: resultSummary(call),
        })),
      });
    } catch (error) {
      response.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });
}
