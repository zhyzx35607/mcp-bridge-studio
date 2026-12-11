import { randomUUID } from "node:crypto";
import express, { type Express, type Router } from "express";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  resolveStepArguments,
  type WorkflowDefinition,
} from "../workflow_composer/workflow.js";
import type { ToolCallHistoryInput } from "../tool_call_history/store.js";
import { ToolChainStore, type ToolChain, type ToolChainRun, type ToolChainStepRun } from "./store.js";

type GetClientForServer = (serverId: string) => Client | undefined;
type GetServerName = (serverId: string) => string | undefined;
export type ToolChainCallLogger = (call: ToolCallHistoryInput) => void | Promise<void>;

export function createToolChainsRouter(
  storageDirectory: string,
  getClientForServer: GetClientForServer,
  getServerName: GetServerName,
  onToolCall?: ToolChainCallLogger,
): Router {
  const router = express.Router();
  const chains = new ToolChainStore(storageDirectory);
  const runningChains = new Set<string>();

  router.get("/", async (_request, response) => {
    try {
      response.json({ chains: await chains.list() });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  router.post("/", async (request, response) => {
    try {
      const chain = await chains.create(request.body);
      response.status(201).json({ chain });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  router.get("/:id", async (request, response) => {
    try {
      const chain = await chains.get(request.params.id);
      if (!chain) {
        response.status(404).json({ error: "未找到该工具流程。" });
        return;
      }
      response.json({ chain });
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  router.put("/:id", async (request, response) => {
    try {
      const chain = await chains.update(request.params.id, request.body);
      if (!chain) {
        response.status(404).json({ error: "未找到该工具流程。" });
        return;
      }
      response.json({ chain });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  router.patch("/:id", async (request, response) => {
    try {
      const chain = await chains.rename(request.params.id, request.body?.name);
      if (!chain) {
        response.status(404).json({ error: "未找到该工具流程。" });
        return;
      }
      response.json({ chain });
    } catch (error) {
      response.status(400).json({ error: errorMessage(error) });
    }
  });

  router.delete("/:id", async (request, response) => {
    try {
      if (runningChains.has(request.params.id)) {
        response.status(409).json({ error: "工具流程正在执行。" });
        return;
      }
      if (!await chains.delete(request.params.id)) {
        response.status(404).json({ error: "未找到该工具流程。" });
        return;
      }
      response.status(204).end();
    } catch (error) {
      response.status(500).json({ error: errorMessage(error) });
    }
  });

  router.post("/:id/run", async (request, response) => {
    const id = request.params.id;
    if (runningChains.has(id)) {
      response.status(409).json({ error: "该工具流程正在执行。" });
      return;
    }
    runningChains.add(id);
    try {
      const chain = await chains.get(id);
      if (!chain) {
        response.status(404).json({ error: "未找到该工具流程。" });
        return;
      }
      const fromStepId = request.body?.fromStepId;
      let startIndex = 0;
      const priorResults: Record<string, unknown> = {};
      const previousRun = chain.lastRun;
      const workflow: WorkflowDefinition = {
        id: chain.id,
        name: chain.name,
        inputs: [],
        steps: chain.steps,
      };
      if (fromStepId !== undefined) {
        if (typeof fromStepId !== "string" || !fromStepId.trim()) {
          response.status(400).json({ error: "重试步骤必须是有效的步骤 ID。" });
          return;
        }
        startIndex = chain.steps.findIndex((step) => step.id === fromStepId);
        if (
          startIndex < 0 ||
          !previousRun ||
          previousRun.serverId !== chain.serverId ||
          previousRun.status !== "failed"
        ) {
          response.status(409).json({ error: "只能从上次运行失败的步骤继续。" });
          return;
        }
        if (previousRun.steps[startIndex]?.stepId !== fromStepId || previousRun.steps[startIndex]?.status !== "failed") {
          response.status(409).json({ error: "所选步骤不是上次运行中的失败步骤。" });
          return;
        }
        for (let index = 0; index < startIndex; index += 1) {
          const step = chain.steps[index]!;
          const previousStepRun = previousRun.steps[index];
          if (
            !previousStepRun ||
            previousStepRun.stepId !== step.id ||
            previousStepRun.tool !== step.tool ||
            previousStepRun.status !== "success" ||
            !Object.hasOwn(previousStepRun, "result")
          ) {
            response.status(409).json({ error: "失败步骤之前的步骤结果已不完整，请重新运行整个流程。" });
            return;
          }
          const currentArguments = resolveStepArguments(workflow, step.id, {}, priorResults);
          if (!sameJsonValue(currentArguments, previousStepRun.arguments)) {
            response.status(409).json({ error: "失败步骤之前的参数已更改，请重新运行整个流程。" });
            return;
          }
          priorResults[step.id] = previousStepRun.result;
        }
      }
      const client = getClientForServer(chain.serverId);
      if (!client) {
        response.status(409).json({ error: "请先连接流程所用的 MCP 服务器。" });
        return;
      }
      const { tools } = await client.listTools();
      const unavailableTool = chain.steps.find((step) => !tools.some((tool) => tool.name === step.tool));
      if (unavailableTool) {
        response.status(409).json({ error: `工具“${unavailableTool.tool}”已不在该 MCP 服务器的工具列表中。` });
        return;
      }

      const run: ToolChainRun = {
        id: randomUUID(),
        serverId: chain.serverId,
        status: "running",
        startedAt: new Date().toISOString(),
        steps: chain.steps.map((step, index): ToolChainStepRun => ({
          ...(index < startIndex && previousRun ? previousRun.steps[index] : {}),
          stepId: step.id,
          tool: step.tool,
          status: index < startIndex ? "success" : "pending",
        })),
      };
      const serverName = getServerName(chain.serverId)?.trim() || client.getServerVersion()?.name || chain.serverId;
      await chains.saveRun(id, run);

      for (const [index, step] of chain.steps.entries()) {
        if (index < startIndex) continue;
        const stepRun = run.steps[index]!;
        stepRun.status = "running";
        stepRun.startedAt = new Date().toISOString();
        await chains.saveRun(id, run);
        const started = process.hrtime.bigint();
        let argumentsObject: Record<string, unknown> | undefined;
        let callAttempted = false;
        try {
          argumentsObject = resolveStepArguments(workflow, step.id, {}, priorResults);
          stepRun.arguments = argumentsObject;
          callAttempted = true;
          const result = await client.callTool({ name: step.tool, arguments: argumentsObject });
          const durationMs = Math.round(Number(process.hrtime.bigint() - started) / 1_000_000 * 100) / 100;
          const resultError = isRecord(result) && result.isError === true;
          const error = resultError ? textFromResult(result) || "MCP 工具执行失败。" : undefined;
          await logToolCall(onToolCall, {
            serverId: chain.serverId,
            serverName,
            toolName: step.tool,
            arguments: argumentsObject,
            result,
            ...(error ? { error } : {}),
            durationMs,
            executedAt: stepRun.startedAt,
          });
          stepRun.status = error ? "failed" : "success";
          stepRun.result = result;
          if (error) stepRun.error = error;
          stepRun.durationMs = durationMs;
          stepRun.completedAt = new Date().toISOString();
          if (!error) priorResults[step.id] = result;
        } catch (error) {
          const message = errorMessage(error);
          const durationMs = Math.round(Number(process.hrtime.bigint() - started) / 1_000_000 * 100) / 100;
          stepRun.status = "failed";
          stepRun.error = message;
          stepRun.durationMs = durationMs;
          stepRun.completedAt = new Date().toISOString();
          if (callAttempted && argumentsObject) {
            await logToolCall(onToolCall, {
              serverId: chain.serverId,
              serverName,
              toolName: step.tool,
              arguments: argumentsObject,
              error: message,
              durationMs,
              executedAt: stepRun.startedAt,
            });
          }
        }
        if (stepRun.status === "failed") {
          for (const skipped of run.steps.slice(index + 1)) skipped.status = "skipped";
          run.status = "failed";
          run.completedAt = new Date().toISOString();
          await chains.saveRun(id, run);
          response.json({ chain: await chains.get(id) });
          return;
        }
        await chains.saveRun(id, run);
      }

      run.status = "success";
      run.completedAt = new Date().toISOString();
      await chains.saveRun(id, run);
      response.json({ chain: await chains.get(id) });
    } catch (error) {
      response.status(502).json({ error: errorMessage(error) });
    } finally {
      runningChains.delete(id);
    }
  });

  return router;
}

export function mountToolChains(
  app: Express,
  storageDirectory: string,
  getClientForServer: GetClientForServer,
  getServerName: GetServerName,
  onToolCall?: ToolChainCallLogger,
): void {
  app.use("/api/tool-chains", createToolChainsRouter(storageDirectory, getClientForServer, getServerName, onToolCall));
}

async function logToolCall(onToolCall: ToolChainCallLogger | undefined, call: ToolCallHistoryInput): Promise<void> {
  if (!onToolCall) return;
  try {
    await onToolCall(call);
  } catch (error) {
    console.error("工具链调用历史保存失败：", errorMessage(error));
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textFromResult(value: unknown): string {
  if (!isRecord(value) || !Array.isArray(value.content)) return "";
  return value.content
    .filter((item) => isRecord(item) && item.type === "text" && typeof item.text === "string")
    .map((item) => (item as { text: string }).text)
    .join("\n");
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
