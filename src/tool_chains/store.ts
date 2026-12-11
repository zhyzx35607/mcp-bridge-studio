import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { validateWorkflow, type WorkflowStep } from "../workflow_composer/workflow.js";

export type ToolChainStep = WorkflowStep;

export type ToolChainStepRun = {
  stepId: string;
  tool: string;
  arguments?: Record<string, unknown>;
  status: "pending" | "running" | "success" | "failed" | "skipped";
  result?: unknown;
  error?: string;
  durationMs?: number;
  startedAt?: string;
  completedAt?: string;
};

export type ToolChainRun = {
  id: string;
  serverId: string;
  status: "running" | "success" | "failed";
  startedAt: string;
  completedAt?: string;
  steps: ToolChainStepRun[];
};

export type ToolChain = {
  id: string;
  name: string;
  serverId: string;
  steps: ToolChainStep[];
  createdAt: string;
  updatedAt: string;
  lastRun?: ToolChainRun;
};

export type NewToolChain = Pick<ToolChain, "name" | "serverId" | "steps">;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label}不能为空。`);
  return value.trim();
}

function normalizeDefinition(value: unknown, id?: string, createdAt?: string): Omit<ToolChain, "updatedAt" | "lastRun"> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("流程内容必须是 JSON 对象。");
  const input = value as Record<string, unknown>;
  const name = nonEmptyString(input.name, "流程名称");
  const serverId = nonEmptyString(input.serverId, "MCP 服务器");
  const steps = input.steps;
  const normalizedWorkflow = validateWorkflow({
    id: id ?? (typeof input.id === "string" ? input.id : randomUUID()),
    name,
    inputs: Array.isArray(input.inputs) ? input.inputs : [],
    steps,
  });
  if (normalizedWorkflow.steps.length < 2 || normalizedWorkflow.steps.length > 4) {
    throw new Error("工具流程需要包含 2 到 4 个步骤。");
  }
  const now = new Date().toISOString();
  return {
    id: normalizedWorkflow.id,
    name,
    serverId,
    steps: clone(normalizedWorkflow.steps),
    createdAt: createdAt ?? now,
  };
}

export class ToolChainStore {
  private readonly file: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(storageDirectory: string) {
    this.file = path.join(storageDirectory, "tool-chains.json");
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async read(): Promise<ToolChain[]> {
    try {
      const value = JSON.parse(await readFile(this.file, "utf8")) as unknown;
      if (!Array.isArray(value)) throw new Error("本地保存的工具流程数据格式无效。");
      return value as ToolChain[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  private async write(chains: ToolChain[]): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporaryFile = `${this.file}.${randomUUID()}.tmp`;
    await writeFile(temporaryFile, `${JSON.stringify(chains, null, 2)}\n`, { mode: 0o600 });
    await rename(temporaryFile, this.file);
  }

  list(): Promise<ToolChain[]> {
    return this.exclusive(async () => (await this.read())
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .map((chain) => clone(chain)));
  }

  get(id: string): Promise<ToolChain | undefined> {
    return this.exclusive(async () => {
      const chain = (await this.read()).find((candidate) => candidate.id === id);
      return chain ? clone(chain) : undefined;
    });
  }

  create(input: NewToolChain): Promise<ToolChain> {
    return this.exclusive(async () => {
      const normalized = normalizeDefinition(input);
      const now = new Date().toISOString();
      const chain: ToolChain = { ...normalized, updatedAt: now };
      const chains = await this.read();
      chains.unshift(chain);
      await this.write(chains);
      return clone(chain);
    });
  }

  update(id: string, input: NewToolChain): Promise<ToolChain | undefined> {
    return this.exclusive(async () => {
      const chains = await this.read();
      const index = chains.findIndex((candidate) => candidate.id === id);
      if (index < 0) return undefined;
      const previous = chains[index]!;
      const normalized = normalizeDefinition(input, id, previous.createdAt);
      const updated: ToolChain = {
        ...normalized,
        updatedAt: new Date().toISOString(),
        ...(previous.lastRun && previous.serverId === normalized.serverId ? { lastRun: previous.lastRun } : {}),
      };
      chains[index] = updated;
      await this.write(chains);
      return clone(updated);
    });
  }

  rename(id: string, name: string): Promise<ToolChain | undefined> {
    return this.exclusive(async () => {
      const chains = await this.read();
      const chain = chains.find((candidate) => candidate.id === id);
      if (!chain) return undefined;
      chain.name = nonEmptyString(name, "流程名称");
      chain.updatedAt = new Date().toISOString();
      await this.write(chains);
      return clone(chain);
    });
  }

  delete(id: string): Promise<boolean> {
    return this.exclusive(async () => {
      const chains = await this.read();
      const remaining = chains.filter((candidate) => candidate.id !== id);
      if (remaining.length === chains.length) return false;
      await this.write(remaining);
      return true;
    });
  }

  saveRun(id: string, run: ToolChainRun): Promise<ToolChain | undefined> {
    return this.exclusive(async () => {
      const chains = await this.read();
      const chain = chains.find((candidate) => candidate.id === id);
      if (!chain) return undefined;
      chain.lastRun = clone(run);
      chain.updatedAt = new Date().toISOString();
      await this.write(chains);
      return clone(chain);
    });
  }
}
