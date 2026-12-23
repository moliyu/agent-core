export type StudioSlotId = "ide" | "app";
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

export interface EnvFormDraft {
  id: string | null;
  name: string;
  ideUrl: string;
  appUrl: string;
  description: string;
}

export interface StudioEnvironment {
  id: string;
  name: string;
  ideUrl: string;
  appUrl: string;
  description?: string;
  updatedAt: number;
}

export interface EngineModelOption {
  id: string;
  label: string;
  description?: string;
  default?: boolean;
}

export interface AgentProbeResult {
  id: AgentEngineId;
  name: string;
  label?: string;
  description?: string;
  installed: boolean;
  version?: string;
  binaryPath?: string;
  error?: string;
  models?: EngineModelOption[];
  defaultModel?: string;
  supportsMcp?: boolean;
  mcpModeDescription?: string;
}

export interface PendingApprovalItem {
  approvalId: string;
  toolName: string;
  title: string;
  targetSummary: string;
  payload?: unknown;
  createdAt: number;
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

export interface StudioSessionRecord {
  id: string;
  title: string;
  engine: AgentEngineId;
  model?: string;
  engineSessionId?: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatTurnMessage[];
}

export interface StudioStatePayload {
  host: string;
  port: number;
  idePort: number;
  appPort: number;
  ideUrl: string;
  appUrl: string;
  activeEnvId: string | null;
  environments: StudioEnvironment[];
  activeSlot: StudioSlotId;
  workspaceDir: string;
  sessionId: string;
  sessions?: StudioSessionSummary[];
  running: boolean;
  slots: StudioSlotSnapshot[];
  engines: AgentProbeResult[];
  pendingApprovals: PendingApprovalItem[];
}

export interface ToolCallItem {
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

export interface ChatTurnMessage {
  id: string;
  role: "user" | "assistant" | "error";
  text: string;
  pickedElements?: PickedElementInfo[];
  attachments?: AttachmentRef[];
  thinking?: string;
  tools?: ToolCallItem[];
  blocks?: ChatTurnBlock[];
  status?: "streaming" | "done" | "aborted" | "error";
  durationMs?: number;
  engine?: string;
  engineLabel?: string;
  model?: string;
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
