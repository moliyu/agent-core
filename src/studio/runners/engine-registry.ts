import type {
  AgentEngineId,
  AgentProbeResult,
  AgentRunner,
  EngineDescriptor,
  EngineModelListResult,
} from "../types.js";
import { AgyRunner } from "./agy-runner.js";
import { ClaudeCodeRunner } from "./claude-code-runner.js";
import { CodexRunner } from "./codex-runner.js";
import {
  CLAUDE_PUBLIC_MODEL_ALIASES,
  createCachedModelLister,
  createCliDefaultModelOption,
  discoverAgyModels,
  discoverPiModels,
  loadClaudeModelsFromConfig,
  loadCodexModelsFromConfig,
} from "./model-discovery.js";
import { PiRunner } from "./pi-runner.js";

export {
  CLAUDE_PUBLIC_MODEL_ALIASES,
  DEFAULT_MODEL_CACHE_TTL_MS,
  DEFAULT_MODEL_DISCOVERY_TIMEOUT_MS,
  createCachedModelLister,
  createCliDefaultModelOption,
  discoverAgyModels,
  discoverPiModels,
  loadClaudeModelsFromConfig,
  loadCodexModelsFromConfig,
  parseAgyModelsOutput,
  parsePiModelsOutput,
  resolvePiDefaultModelId,
} from "./model-discovery.js";

/**
 * 插件化多引擎注册表：
 * 后续接入 OpenCode / Qwen 等任意 CLI 引擎时，只需调用 registry.register(descriptor) 即可。
 */
export class EngineRegistry {
  private descriptors = new Map<AgentEngineId, EngineDescriptor>();
  private runnerInstances = new Map<AgentEngineId, AgentRunner>();

  public register(descriptor: EngineDescriptor): void {
    this.descriptors.set(descriptor.id, descriptor);
    this.runnerInstances.delete(descriptor.id);
  }

  public unregister(id: AgentEngineId): boolean {
    this.runnerInstances.delete(id);
    return this.descriptors.delete(id);
  }

  public get(id: AgentEngineId): EngineDescriptor | undefined {
    return this.descriptors.get(id);
  }

  public has(id: AgentEngineId): boolean {
    return this.descriptors.has(id);
  }

  public list(): EngineDescriptor[] {
    return Array.from(this.descriptors.values());
  }

  public getRunner(id: AgentEngineId): AgentRunner | undefined {
    const existing = this.runnerInstances.get(id);
    if (existing) return existing;
    const desc = this.descriptors.get(id);
    if (!desc) return undefined;
    const created = desc.createRunner();
    this.runnerInstances.set(id, created);
    return created;
  }

  public async probeAll(options?: { force?: boolean }): Promise<AgentProbeResult[]> {
    const list = this.list();
    return Promise.all(
      list.map(async (desc) => {
        const [detected, listed] = await Promise.all([
          desc.detect(),
          desc.listModels
            ? desc
                .listModels({ force: options?.force })
                .catch((): EngineModelListResult | undefined => undefined)
            : Promise.resolve(undefined),
        ]);

        const models =
          listed?.models && listed.models.length > 0
            ? listed.models
            : detected.models && detected.models.length > 0
              ? detected.models
              : desc.models;
        const defaultModel =
          listed?.defaultModel ?? detected.defaultModel ?? desc.defaultModel;

        return {
          id: desc.id,
          name: desc.label,
          label: desc.label,
          description: desc.description,
          supportsMcp: desc.supportsMcp,
          mcpModeDescription: desc.mcpModeDescription,
          ...detected,
          models,
          defaultModel,
        };
      })
    );
  }
}

export function createCodexDescriptor(runner = new CodexRunner()): EngineDescriptor {
  const listModels = createCachedModelLister(async () => loadCodexModelsFromConfig());
  return {
    id: "codex",
    label: "Codex",
    description:
      "OpenAI Codex CLI（优先通过 app-server JSON-RPC 逐字流式执行，兼容 exec --json 自动降级与动态挂载 Studio MCP）",
    models: [createCliDefaultModelOption("使用 ~/.codex/config.toml 或账号默认模型")],
    defaultModel: "",
    supportsMcp: true,
    mcpModeDescription: "通过 -c mcp_servers.oasis-studio.* 动态挂载内置 /mcp 端点",
    detect: async () => {
      const r = await runner.probe();
      return {
        installed: r.installed,
        version: r.version,
        binaryPath: r.binaryPath,
        error: r.error,
      };
    },
    listModels,
    createRunner: () => runner,
  };
}

export function createClaudeCodeDescriptor(runner = new ClaudeCodeRunner()): EngineDescriptor {
  const listModels = createCachedModelLister(async () => loadClaudeModelsFromConfig());
  return {
    id: "claude-code",
    label: "Claude Code",
    description: "Anthropic Claude Code CLI（通过 --strict-mcp-config 挂载内置 MCP）",
    models: [
      createCliDefaultModelOption("使用 Claude Code 默认配置"),
      ...CLAUDE_PUBLIC_MODEL_ALIASES,
    ],
    defaultModel: "",
    supportsMcp: true,
    mcpModeDescription: "通过临时 --mcp-config JSON 挂载内置 /mcp 端点",
    detect: async () => {
      const r = await runner.probe();
      return {
        installed: r.installed,
        version: r.version,
        binaryPath: r.binaryPath,
        error: r.error,
      };
    },
    listModels,
    createRunner: () => runner,
  };
}

export function createAgyDescriptor(runner = new AgyRunner()): EngineDescriptor {
  const listModels = createCachedModelLister(async () => discoverAgyModels());
  return {
    id: "agy",
    label: "Agy",
    description: "Antigravity CLI（无头 stream-json 流式执行，支持多模型动态切换与会话续跑）",
    models: [createCliDefaultModelOption("使用 Agy CLI 默认模型")],
    defaultModel: "",
    supportsMcp: true,
    mcpModeDescription:
      "Agy 的 --settings 仅支持 agentMode/permissions；MCP 服务器由 agy mcp add 管理（自动复用本机 oasis-editor MCP）",
    detect: async () => {
      const r = await runner.probe();
      return {
        installed: r.installed,
        version: r.version,
        binaryPath: r.binaryPath,
        error: r.error,
      };
    },
    listModels,
    createRunner: () => runner,
  };
}

export function createPiDescriptor(runner = new PiRunner()): EngineDescriptor {
  const listModels = createCachedModelLister(async () => discoverPiModels());
  return {
    id: "pi",
    label: "Pi",
    description:
      "Pi Coding Agent CLI（-p --mode json 流式执行，支持多 Provider 模型透传、--session-id 续跑与扩展动态挂载 MCP）",
    models: [createCliDefaultModelOption("使用 ~/.pi/agent/settings.json 默认模型")],
    defaultModel: "",
    supportsMcp: true,
    mcpModeDescription:
      "通过临时 -e 扩展调用 pi.registerMcpServer 动态挂载内置 /mcp（exposure=direct），并兼容 ~/.pi/agent/mcp.json",
    detect: async () => {
      const r = await runner.probe();
      return {
        installed: r.installed,
        version: r.version,
        binaryPath: r.binaryPath,
        error: r.error,
      };
    },
    listModels,
    createRunner: () => runner,
  };
}

export function createDefaultEngineRegistry(): EngineRegistry {
  const registry = new EngineRegistry();
  registry.register(createCodexDescriptor());
  registry.register(createClaudeCodeDescriptor());
  registry.register(createAgyDescriptor());
  registry.register(createPiDescriptor());
  return registry;
}
