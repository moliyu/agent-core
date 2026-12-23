export type StudioSlotId = "ide" | "app";

/**
 * 可扩展的引擎标识：内置 "codex" | "claude-code" | "agy" | "pi"，外部也可通过 EngineRegistry 注册新引擎。
 */
export type AgentEngineId = string;

export type PermissionProfile = "safe" | "workspace-write" | "full-auto";

export interface StudioSlotSnapshot {
  slotId: StudioSlotId;
  targetUrl: string;
  proxyPort: number;
  connected: boolean;
  currentUrl?: string;
  title?: string;
  bridgeReady: boolean;
  pickerActive?: boolean;
  updatedAt: number;
}

export interface PickedElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PickedElementInfo {
  slotId?: StudioSlotId;
  nodeId?: string;
  componentName?: string;
  tagName: string;
  text?: string;
  selector: string;
  parentNodeId?: string;
  parentComponentName?: string;
  rect: PickedElementRect;
  url: string;
  pickedAt?: number;
}

export interface AttachmentRef {
  id: string;
  name: string;
  path: string;
  mimeType: string;
  size: number;
  url?: string;
}

export interface StudioEnvironment {
  id: string;
  name: string;
  ideUrl: string;
  appUrl: string;
  description?: string;
  updatedAt: number;
}

export interface StudioEnvironmentStoreData {
  activeEnvId: string | null;
  environments: StudioEnvironment[];
}

export interface EngineModelOption {
  id: string;
  label: string;
  description?: string;
  default?: boolean;
}

export interface EngineDetectResult {
  installed: boolean;
  version?: string;
  binaryPath?: string;
  error?: string;
  models?: EngineModelOption[];
  defaultModel?: string;
}

export interface EngineModelListResult {
  models: EngineModelOption[];
  defaultModel?: string;
}

export interface AgentProbeResult extends EngineDetectResult {
  id: AgentEngineId;
  name: string;
  label?: string;
  description?: string;
  models?: EngineModelOption[];
  defaultModel?: string;
  supportsMcp?: boolean;
  mcpModeDescription?: string;
}

export interface EngineDescriptor {
  id: AgentEngineId;
  label: string;
  description: string;
  models: EngineModelOption[];
  defaultModel: string;
  supportsMcp: boolean;
  mcpModeDescription?: string;
  detect(): Promise<EngineDetectResult>;
  listModels?(options?: { force?: boolean }): Promise<EngineModelListResult>;
  createRunner(): AgentRunner;
}

export interface AgentRunRequest {
  sessionId: string;
  engineSessionId?: string;
  prompt: string;
  cwd: string;
  model?: string;
  attachments?: AttachmentRef[];
  mcpEndpoint: {
    url: string;
    token: string;
  };
  permissionProfile: PermissionProfile;
  signal: AbortSignal;
}

export type StudioAgentEvent =
  | {
      type: "session_init";
      sessionId: string;
      engineSessionId?: string;
      engine: AgentEngineId;
      model?: string;
    }
  | {
      type: "thinking_delta";
      sessionId: string;
      text: string;
    }
  | {
      type: "text_delta";
      sessionId: string;
      text: string;
    }
  | {
      type: "tool_start";
      sessionId: string;
      callId: string;
      toolName: string;
      args?: unknown;
      startedAt: number;
    }
  | {
      type: "tool_result";
      sessionId: string;
      callId: string;
      toolName?: string;
      ok: boolean;
      summary?: string;
      durationMs?: number;
      raw?: unknown;
    }
  | {
      type: "approval_required";
      sessionId?: string;
      approvalId: string;
      toolName: string;
      title: string;
      targetSummary: string;
      payload?: unknown;
      createdAt: number;
    }
  | {
      type: "approval_resolved";
      approvalId: string;
      approved: boolean;
      reason?: string;
    }
  | {
      type: "turn_complete";
      sessionId: string;
      status: "ok" | "aborted" | "error";
      durationMs: number;
      usage?: Record<string, unknown>;
      engineSessionId?: string;
    }
  | {
      type: "error";
      sessionId?: string;
      code: string;
      message: string;
      recoverable?: boolean;
    };

export interface AgentRunner {
  readonly id: AgentEngineId;
  readonly displayName: string;
  probe(): Promise<AgentProbeResult>;
  runTurn(
    req: AgentRunRequest,
    onEvent: (event: StudioAgentEvent) => void
  ): Promise<{ engineSessionId?: string }>;
}

export interface PendingApprovalItem {
  approvalId: string;
  toolName: string;
  title: string;
  targetSummary: string;
  payload?: unknown;
  createdAt: number;
}

export interface PersistedToolCall {
  callId: string;
  toolName: string;
  args?: unknown;
  status: "running" | "ok" | "error";
  startedAt: number;
  durationMs?: number;
  summary?: string;
}

export type ChatTurnBlock =
  | {
      type: "thinking";
      text: string;
    }
  | {
      type: "text";
      text: string;
    }
  | {
      type: "tool";
      callId: string;
      toolName: string;
      args?: unknown;
      status: "running" | "ok" | "error";
      startedAt?: number;
      durationMs?: number;
      summary?: string;
    };

export interface PersistedChatMessage {
  id: string;
  role: "user" | "assistant" | "error";
  text: string;
  pickedElements?: PickedElementInfo[];
  attachments?: AttachmentRef[];
  thinking?: string;
  tools?: PersistedToolCall[];
  blocks?: ChatTurnBlock[];
  status?: "streaming" | "done" | "aborted" | "error";
  durationMs?: number;
  engine?: string;
  engineLabel?: string;
  model?: string;
  createdAt?: number;
}

export interface StudioSessionRecord {
  id: string;
  title: string;
  engine: AgentEngineId;
  model?: string;
  engineSessionId?: string;
  engineSessionIds?: Record<string, string>;
  createdAt: number;
  updatedAt: number;
  messages: PersistedChatMessage[];
}

export interface StudioSessionSummary {
  id: string;
  title: string;
  engine: AgentEngineId;
  model?: string;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
}

export type WorkspaceSkillSource = "builtin" | "user";

export interface WorkspaceSkill {
  id: string;
  name: string;
  description: string;
  content: string;
  filePath: string;
  extraFileCount: number;
  updatedAt: number;
  source: WorkspaceSkillSource;
  readonly: boolean;
}

export interface CreateWorkspaceSkillInput {
  id: string;
  name?: string;
  description?: string;
  body?: string;
  content?: string;
}

export interface SkillImportFileEntry {
  relativePath: string;
  content: string;
}

export interface SkillImportResult {
  imported: string[];
  skipped: string[];
}
