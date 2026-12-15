import type { AgentEngineId, AgentProbeResult, AgentRunner } from "../types.js";
import { ClaudeCodeRunner } from "./claude-code-runner.js";
import { CodexRunner } from "./codex-runner.js";

export * from "./codex-runner.js";
export * from "./claude-code-runner.js";
export * from "./process-utils.js";

export function createDefaultRunners(): Record<AgentEngineId, AgentRunner> {
  return {
    codex: new CodexRunner(),
    "claude-code": new ClaudeCodeRunner(),
  };
}

export async function probeAllRunners(
  runners: Record<AgentEngineId, AgentRunner>
): Promise<AgentProbeResult[]> {
  return Promise.all(Object.values(runners).map((r) => r.probe()));
}
