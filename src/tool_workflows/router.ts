import type { Express, Router } from "express";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  createToolChainsRouter,
  type ToolChainCallLogger,
} from "../tool_chains/router.js";
import type {
  ToolChain,
  ToolChainRun,
  ToolChainStep,
  ToolChainStepRun,
} from "../tool_chains/store.js";

/** Public workflow names for the existing saved tool-chain representation. */
export type ToolWorkflow = ToolChain;
export type ToolWorkflowStep = ToolChainStep;
export type ToolWorkflowRun = ToolChainRun;
export type ToolWorkflowStepRun = ToolChainStepRun;
export type ToolWorkflowCallLogger = ToolChainCallLogger;

/**
 * Builds the saved workflow API while reusing the established implementation,
 * storage format, MCP execution path, result-reference resolver, and run history.
 */
export function createToolWorkflowsRouter(
  storageDirectory: string,
  getClientForServer: (serverId: string) => Client | undefined,
  getServerName: (serverId: string) => string | undefined,
  onToolCall?: ToolWorkflowCallLogger,
): Router {
  return createToolChainsRouter(storageDirectory, getClientForServer, getServerName, onToolCall);
}

/** Mounts one router at both API paths, sharing its store and run lock. */
export function mountToolWorkflows(
  app: Express,
  storageDirectory: string,
  getClientForServer: (serverId: string) => Client | undefined,
  getServerName: (serverId: string) => string | undefined,
  onToolCall?: ToolWorkflowCallLogger,
): void {
  const router = createToolWorkflowsRouter(storageDirectory, getClientForServer, getServerName, onToolCall);
  app.use("/api/tool-workflows", router);
  app.use("/api/tool-chains", router);
}
