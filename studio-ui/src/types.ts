export type StudioSlotId = "ide" | "app";
export type AgentEngineId = "codex" | "claude-code";
export type PermissionProfile = "safe" | "workspace-write" | "full-auto";

export interface StudioSlotSnapshot {
  slotId: StudioSlotId;
  targetUrl: string;
  proxyPort: number;
  connected: boolean;
  currentUrl?: string;
  title?: string;
  bridgeReady: boolean;
  updatedAt: number;
}

export interface AgentProbeResult {
  id: AgentEngineId;
  name: string;
  installed: boolean;
  version?: string;
  binaryPath?: string;
  error?: string;
}

export interface PendingApprovalItem {
  approvalId: string;
  toolName: string;
  title: string;
  targetSummary: string;
  payload?: unknown;
  createdAt: number;
}

export interface StudioStatePayload {
  host: string;
  port: number;
  idePort: number;
  appPort: number;
  ideUrl: string;
  appUrl: string;
  activeSlot: StudioSlotId;
  workspaceDir: string;
  sessionId: string;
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

export interface ChatTurnMessage {
  id: string;
  role: "user" | "assistant" | "error";
  text: string;
  thinking?: string;
  tools?: ToolCallItem[];
  status?: "streaming" | "done" | "aborted" | "error";
  durationMs?: number;
}
