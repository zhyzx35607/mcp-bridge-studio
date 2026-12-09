import express, { type Express, type Router } from "express";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ToolBatchStore, type ToolBatch, type ToolBatchRow } from "./store.js";
import type { ToolCallHistoryInput } from "../tool_call_history/store.js";

type GetClientForServer = (serverId: string) => Client | undefined;
type GetServerName = (serverId: string) => string | undefined;
export type ToolBatchCallLogger = (call: ToolCallHistoryInput) => void | Promise<void>;

export function createToolBatchesRouter(
  storageDirectory: string,
  getClientForServer: GetClientForServer,
  getServerName: GetServerName,
  onToolCall?: ToolBatchCallLogger,
): Router {
  const router = express.Router();
  const batches = new ToolBatchStore(storageDirectory);
  const runningBatches = new Set<string>();

  router.post("/", async (request, response) => {
    let serverId: string;
    let toolName: string;
    try {
      serverId = requiredString(request.body?.serverId, "目标服务器标识");
      toolName = requiredString(request.body?.tool, "工具名称");
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
      return;
    }
    const inputRows = request.body?.rows;
    if (!Array.isArray(inputRows) || inputRows.length === 0) {
      response.status(400).json({ error: "参数表至少需要一行。" });
      return;
    }
    let argumentRows: Array<Record<string, unknown>>;
    try {
      argumentRows = inputRows.map((row: unknown, index: number) => {
        if (!isRecord(row)) throw new Error(`第 ${index + 1} 行必须是对象。`);
        const argumentsObject = "arguments" in row ? row.arguments : row;
        if (!isRecord(argumentsObject)) throw new Error(`第 ${index + 1} 行的参数必须是对象。`);
        return cloneJson(argumentsObject, `第 ${index + 1} 行参数`);
      });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
      return;
    }

    const client = getClientForServer(serverId);
    if (!client) {
      response.status(409).json({ error: "目标 MCP 服务器当前未连接。" });
      return;
    }
    try {
      const { tools } = await client.listTools();
      const tool = tools.find((candidate) => candidate.name === toolName);
      if (!tool) {
        response.status(404).json({ error: "该工具已不在目标服务器的工具列表中。" });
        return;
      }
      const batch = await batches.create({
        serverId,
        serverName: getServerName(serverId)?.trim() || client.getServerVersion()?.name || "MCP 服务器",
        tool: tool.name,
        toolTitle: tool.title?.trim() || tool.name,
        confirmationRequired: tool.annotations?.destructiveHint === true || tool.annotations?.readOnlyHint === false,
        rows: argumentRows,
      });
      response.status(201).json({ batch });
    } catch (error) {
      response.status(502).json({ error: errorMessage(error) });
    }
  });

  router.get("/:id", async (request, response) => {
    try {
      const batch = await batches.get(request.params.id);
      if (!batch) {
        response.status(404).json({ error: "未找到该批次。" });
        return;
      }
      response.json({ batch });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  router.post("/:id/run", async (request, response) => {
    const id = request.params.id;
    if (request.body?.confirmed !== true) {
      response.status(400).json({ error: "运行前必须确认工具、目标服务器和批次数量。" });
      return;
    }
    if (runningBatches.has(id)) {
      response.status(409).json({ error: "该批次正在执行。" });
      return;
    }
    runningBatches.add(id);
    try {
      const batch = await batches.get(id);
      if (!batch) {
        response.status(404).json({ error: "未找到该批次。" });
        return;
      }
      if (batch.confirmationRequired && request.body?.sideEffectConfirmed !== true) {
        response.status(400).json({ error: "该工具可能产生副作用，执行前必须单独确认。" });
        return;
      }
      const client = getClientForServer(batch.serverId);
      if (!client) {
        response.status(409).json({ error: "目标 MCP 服务器当前未连接。" });
        return;
      }
      const { tools } = await client.listTools();
      if (!tools.some((tool) => tool.name === batch.tool)) {
        response.status(404).json({ error: "该工具已不在目标服务器的工具列表中。" });
        return;
      }
      let selectedRows: ToolBatchRow[];
      let updates: Array<{ index: number; arguments: Record<string, unknown> }>;
      try {
        selectedRows = selectRows(batch, request.body?.indices);
        updates = parseArgumentUpdates(request.body?.updates, selectedRows);
      } catch (error) {
        response.status(400).json({ error: errorMessage(error) });
        return;
      }
      if (updates.length) {
        const updated = await batches.updateArguments(id, updates);
        if (!updated) {
          response.status(404).json({ error: "未找到要修改的批次行。" });
          return;
        }
        for (const row of selectedRows) {
          const update = updates.find((item) => item.index === row.index);
          if (update) row.arguments = update.arguments;
        }
      }
      for (const row of selectedRows) {
        const prepared = await batches.updateRow(id, row.index, { status: "pending" });
        if (!prepared) throw new Error("未找到正在执行的批次行。");
        const executedAt = new Date().toISOString();
        const start = process.hrtime.bigint();
        let update: Partial<ToolBatchRow>;
        try {
          const result = await client.callTool({ name: batch.tool, arguments: row.arguments });
          const durationMs = roundedDuration(start);
          const textResult = textFromResult(result);
          await logToolCall(onToolCall, {
            serverId: batch.serverId,
            serverName: batch.serverName,
            toolName: batch.tool,
            arguments: row.arguments,
            result,
            ...(isRecord(result) && result.isError === true ? { error: textResult || "MCP 工具执行失败。" } : {}),
            durationMs,
            executedAt,
          });
          if (isRecord(result) && result.isError === true) {
            update = {
              status: "failed",
              textResult,
              error: textResult || "MCP 工具执行失败。",
              result,
              durationMs,
              executedAt,
            };
          } else {
            update = { status: "success", textResult, result, durationMs, executedAt };
          }
        } catch (error) {
          const durationMs = roundedDuration(start);
          await logToolCall(onToolCall, {
            serverId: batch.serverId,
            serverName: batch.serverName,
            toolName: batch.tool,
            arguments: row.arguments,
            error: errorMessage(error),
            durationMs,
            executedAt,
          });
          update = {
            status: "failed",
            error: errorMessage(error),
            durationMs,
            executedAt,
          };
        }
        await batches.updateRow(id, row.index, update);
      }
      const updated = await batches.get(id);
      response.json({ batch: updated });
    } catch (error) {
      response.status(502).json({ error: errorMessage(error) });
    } finally {
      runningBatches.delete(id);
    }
  });

  router.get("/:id/export.csv", async (request, response) => {
    try {
      const batch = await batches.get(request.params.id);
      if (!batch) {
        response.status(404).json({ error: "未找到该批次。" });
        return;
      }
      const csv = batchCsv(batch);
      response
        .status(200)
        .set("Content-Type", "text/csv; charset=utf-8")
        .set("Content-Disposition", `attachment; filename="tool-batch-${batch.id}.csv"`)
        .set("Cache-Control", "no-store")
        .send(csv);
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  return router;
}

export function mountToolBatches(
  app: Express,
  storageDirectory: string,
  getClientForServer: GetClientForServer,
  getServerName: GetServerName,
  onToolCall?: ToolBatchCallLogger,
): void {
  app.use("/api/tool-batches", createToolBatchesRouter(storageDirectory, getClientForServer, getServerName, onToolCall));
}

async function logToolCall(onToolCall: ToolBatchCallLogger | undefined, call: ToolCallHistoryInput): Promise<void> {
  if (!onToolCall) return;
  try {
    await onToolCall(call);
  } catch (error) {
    console.error("Failed to save tool call history:", errorMessage(error));
  }
}

function selectRows(batch: ToolBatch, suppliedIndices: unknown): ToolBatchRow[] {
  const indices = suppliedIndices === undefined
    ? batch.rows.filter((row) => row.status === "pending").map((row) => row.index)
    : suppliedIndices;
  if (!Array.isArray(indices) || indices.some((index) => !Number.isInteger(index))) {
    throw new Error("indices 必须是行号数组。");
  }
  const uniqueIndices = [...new Set(indices as number[])];
  const rows = uniqueIndices.map((index) => batch.rows.find((row) => row.index === index));
  if (rows.some((row) => !row)) throw new Error("所选行不在此批次中。");
  const selected = rows as ToolBatchRow[];
  if (selected.some((row) => row.status === "success")) {
    throw new Error("成功行不能重跑；请选择待运行或失败的行。");
  }
  return selected;
}

function parseArgumentUpdates(
  value: unknown,
  selectedRows: ToolBatchRow[],
): Array<{ index: number; arguments: Record<string, unknown> }> {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("参数修改列表必须是数组。");
  const selectedIndices = new Set(selectedRows.map((row) => row.index));
  const seen = new Set<number>();
  return value.map((update: unknown) => {
    if (!isRecord(update) || !Number.isInteger(update.index) || !isRecord(update.arguments)) {
      throw new Error("每项参数修改都必须包含行号和参数对象。");
    }
    const index = update.index as number;
    if (!selectedIndices.has(index)) throw new Error("更新的参数行必须包含在本次执行的行号中。");
    if (seen.has(index)) throw new Error("同一行不能重复提交参数修改。");
    seen.add(index);
    return { index, arguments: cloneJson(update.arguments, `第 ${index + 1} 行参数`) };
  });
}

function batchCsv(batch: ToolBatch): string {
  const argumentNames = [...new Set(batch.rows.flatMap((row) => Object.keys(row.arguments)))];
  const headers = ["序号", "状态", ...argumentNames.map((name) => `参数：${name}`), "文本结果", "错误信息", "完整结果 JSON", "耗时（毫秒）", "执行时间"];
  const lines = [headers.map(csvCell).join(",")];
  for (const row of batch.rows) {
    const values = [
      row.index + 1,
      row.status,
      ...argumentNames.map((name) => Object.prototype.hasOwnProperty.call(row.arguments, name) ? argumentCell(row.arguments[name]) : ""),
      row.textResult ?? "",
      row.error ?? "",
      row.result === undefined ? "" : JSON.stringify(row.result),
      row.durationMs ?? "",
      row.executedAt ?? "",
    ];
    lines.push(values.map(csvCell).join(","));
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function csvCell(value: unknown): string {
  let text = typeof value === "string" ? value : String(value ?? "");
  if (/^[=+@\t\r]/.test(text) || /^-\s*[=+@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function argumentCell(value: unknown): string {
  if (typeof value === "string") return value;
  if (value !== null && typeof value === "object") return JSON.stringify(value);
  return String(value ?? "");
}

function textFromResult(result: unknown): string {
  if (!isRecord(result) || !Array.isArray(result.content)) return "";
  return result.content.flatMap((item) =>
    isRecord(item) && item.type === "text" && typeof item.text === "string" ? [item.text] : [],
  ).join("\n");
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label}不能为空。`);
  return value.trim();
}

function cloneJson<T>(value: T, label: string): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    throw new Error(`${label}只能包含 JSON 数据。`);
  }
}

function roundedDuration(start: bigint): number {
  return Math.round(Number(process.hrtime.bigint() - start) / 1_000_000 * 100) / 100;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
