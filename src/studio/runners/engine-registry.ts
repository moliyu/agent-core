import type {
  AgentEngineId,
  AgentProbeResult,
  AgentRunner,
  EngineDescriptor,
  EngineModelOption,
} from "../types.js";
import { AgyRunner } from "./agy-runner.js";
import { ClaudeCodeRunner } from "./claude-code-runner.js";
import { CodexRunner } from "./codex-runner.js";
import { PiRunner } from "./pi-runner.js";

export const CODEX_MODELS: EngineModelOption[] = [
  { id: "", label: "CLI 默认模型", description: "使用 ~/.codex/config.toml 或账号默认模型", default: true },
  { id: "gpt-5.3-codex", label: "GPT-5.3 Codex", description: "Codex 专项优化模型" },
  { id: "gpt-5.2-codex", label: "GPT-5.2 Codex", description: "轻量快速 Codex 模型" },
  { id: "gpt-5.1-codex", label: "GPT-5.1 Codex", description: "稳定版 Codex 模型" },
  { id: "gpt-5", label: "GPT-5", description: "通用旗舰模型" },
  { id: "o3", label: "o3", description: "深度推理模型" },
  { id: "o4-mini", label: "o4-mini", description: "低延迟轻量推理模型" },
];

export const CLAUDE_CODE_MODELS: EngineModelOption[] = [
  { id: "", label: "CLI 默认模型", description: "使用 Claude Code 默认配置", default: true },
  { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", description: "均衡速度与质量" },
  { id: "claude-opus-4-6", label: "Claude Opus 4.6", description: "复杂架构与高难推理" },
  { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", description: "极速响应" },
];

export const AGY_MODELS: EngineModelOption[] = [
  { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)", description: "默认均衡档位", default: true },
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)", description: "高推理强度" },
  { id: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)", description: "快速响应" },
  { id: "gemini-4-carbon-high", label: "Gemini 4 Carbon (High)", description: "Carbon 高精度" },
  { id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)", description: "Carbon 均衡" },
  { id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (Medium)", description: "轻量高性价比" },
  { id: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (Medium)", description: "Agy 托管 Claude Sonnet" },
  { id: "claude-opus-5-5-medium", label: "Claude Opus 5.5 (Medium)", description: "Agy 托管 Claude Opus" },
];

export const PI_MODELS: EngineModelOption[] = [
  { id: "", label: "CLI 默认模型", description: "使用 ~/.pi/agent/settings.json 默认模型", default: true },
  { id: "magpie/codex/gpt-6.2-sol", label: "GPT-6.2 Sol (Magpie)", description: "高推理 Codex 模型" },
  { id: "magpie/codex/gpt-6.3-astra", label: "GPT-6.3 Astra (Magpie)", description: "新一代 Codex 旗舰模型" },
  { id: "magpie/agy-tui/claude-sonnet-5-5", label: "Claude Sonnet 5.5 (Magpie)", description: "均衡代码与推理" },
  { id: "magpie/agy-tui/claude-opus-5-5", label: "Claude Opus 5.5 (Magpie)", description: "复杂任务与架构推理" },
  { id: "google-ai-ultra/gemini-4-neon", label: "Gemini 4 Neon", description: "Google AI Ultra 均衡模型" },
  { id: "google-ai-ultra/gemini-4-carbon", label: "Gemini 4 Carbon", description: "Google AI Ultra 高精度模型" },
  { id: "google-ai-ultra/gemini-4-hydrogen", label: "Gemini 4 Hydrogen", description: "Google AI Ultra 轻量模型" },
  { id: "google-ai-ultra/gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite", description: "极速轻量响应" },
];

/**
 * 插件化多引擎注册表：
 * 后续接入 OpenCode / Pi / Qwen 等任意 CLI 引擎时，只需调用 registry.register(descriptor) 即可。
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

  public async probeAll(): Promise<AgentProbeResult[]> {
    const list = this.list();
    return Promise.all(
      list.map(async (desc) => {
        const detected = await desc.detect();
        return {
          id: desc.id,
          name: desc.label,
          label: desc.label,
          description: desc.description,
          models: desc.models,
          defaultModel: desc.defaultModel,
          supportsMcp: desc.supportsMcp,
          mcpModeDescription: desc.mcpModeDescription,
          ...detected,
        };
      })
    );
  }
}

export function createCodexDescriptor(runner = new CodexRunner()): EngineDescriptor {
  return {
    id: "codex",
    label: "Codex",
    description: "OpenAI Codex CLI（动态挂载 Studio Streamable HTTP MCP，支持多轮 exec resume）",
    models: CODEX_MODELS,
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
    createRunner: () => runner,
  };
}

export function createClaudeCodeDescriptor(runner = new ClaudeCodeRunner()): EngineDescriptor {
  return {
    id: "claude-code",
    label: "Claude Code",
    description: "Anthropic Claude Code CLI（通过 --strict-mcp-config 挂载内置 MCP）",
    models: CLAUDE_CODE_MODELS,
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
    createRunner: () => runner,
  };
}

export function createAgyDescriptor(runner = new AgyRunner()): EngineDescriptor {
  return {
    id: "agy",
    label: "Agy",
    description: "Antigravity CLI（无头 stream-json 流式执行，支持 Gemini 4 / Claude 5.5 多模型切换与会话续跑）",
    models: AGY_MODELS,
    defaultModel: "gemini-4-neon-medium",
    supportsMcp: true,
    mcpModeDescription: "Agy 1.5.x 的 --settings 仅支持 agentMode/permissions；MCP 服务器由 agy mcp add 管理（已自动复用本机 oasis-editor MCP）",
    detect: async () => {
      const r = await runner.probe();
      return {
        installed: r.installed,
        version: r.version,
        binaryPath: r.binaryPath,
        error: r.error,
      };
    },
    createRunner: () => runner,
  };
}

export function createPiDescriptor(runner = new PiRunner()): EngineDescriptor {
  return {
    id: "pi",
    label: "Pi",
    description: "Pi Coding Agent CLI（-p --mode json 流式执行，支持多 Provider 模型透传、--session-id 续跑与扩展动态挂载 MCP）",
    models: PI_MODELS,
    defaultModel: "",
    supportsMcp: true,
    mcpModeDescription: "通过临时 -e 扩展调用 pi.registerMcpServer 动态挂载内置 /mcp（exposure=direct），并兼容 ~/.pi/agent/mcp.json",
    detect: async () => {
      const r = await runner.probe();
      return {
        installed: r.installed,
        version: r.version,
        binaryPath: r.binaryPath,
        error: r.error,
      };
    },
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
