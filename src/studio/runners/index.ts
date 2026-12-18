import type { AgentEngineId, AgentProbeResult, AgentRunner } from "../types.js";
import { AgyRunner } from "./agy-runner.js";
import { ClaudeCodeRunner } from "./claude-code-runner.js";
import { CodexRunner } from "./codex-runner.js";
import { createDefaultEngineRegistry } from "./engine-registry.js";
import { PiRunner } from "./pi-runner.js";

export * from "./codex-app-server.js";
export * from "./codex-runner.js";
export * from "./claude-code-runner.js";
export * from "./agy-runner.js";
export * from "./pi-runner.js";
export * from "./engine-registry.js";
export * from "./model-discovery.js";
export * from "./process-utils.js";

export function createDefaultRunners(): Record<AgentEngineId, AgentRunner> {
  return {
    codex: new CodexRunner(),
    "claude-code": new ClaudeCodeRunner(),
    agy: new AgyRunner(),
    pi: new PiRunner(),
  };
}

export async function probeAllRunners(
  runners?: Record<AgentEngineId, AgentRunner>
): Promise<AgentProbeResult[]> {
  if (!runners) {
    return createDefaultEngineRegistry().probeAll();
  }
  return Promise.all(Object.values(runners).map((r) => r.probe()));
}
