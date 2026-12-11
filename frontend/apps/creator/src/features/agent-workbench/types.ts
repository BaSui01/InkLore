// Aligned with internal/agent/domain/run_types.go and internal/llm/domain/types.go

export type RunStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "waiting_clarification"
  | "cancelling"
  | "succeeded"
  | "failed"
  | "cancelled";

export type NodeStatus =
  | "pending"
  | "ready"
  | "running"
  | "waiting_approval"
  | "waiting_clarification"
  | "retry_wait"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "skipped";

export type NodePhase = "think" | "act" | "observe";

export type ExecutionStatus =
  | "prepared"
  | "dispatching"
  | "succeeded"
  | "failed"
  | "unknown";

export type ApprovalStatus =
  | "pending"
  | "consumed"
  | "rejected"
  | "expired"
  | "cancelled";

export type ArtifactKind =
  | "chapter_draft"
  | "rewrite_suggestion"
  | "outline_suggestion"
  | "worldview_suggestion"
  | "analysis_result"
  | "audit_result";

export type ThinkingEffort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type ServiceTier = "standard" | "fast" | "ultrafast";
export type AgentMotionPack =
  | "ink_flow"
  | "minimal_pulse"
  | "orbital_radar"
  | "brush_stroke"
  | "prism_wave"
  | "clockwork_astrolabe"
  | "zen_ripple"
  | "reduced";
export type ToolPermissionPolicy = "read_only" | "ask_risk" | "auto";

export interface ModelCapabilitySpec {
  id: string;
  label: string;
  provider?: string;
  upstreamName?: string;
  description: string;
  contextWindow: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  supportsVision: boolean;
  supportedThinkingEfforts: ThinkingEffort[];
  supportedServiceTiers: ServiceTier[];
  defaultThinkingEffort?: ThinkingEffort;
  defaultServiceTier?: ServiceTier;
}

export interface WorkbenchImageAttachment {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  dataUrl: string;
}

export interface ClarificationOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface ClarificationQuestion {
  id: string;
  tabLabel: string;
  prompt: string;
  options: ClarificationOption[];
  allowCustomInput?: boolean;
}

export interface ClarificationSubmission {
  answers: Record<string, { optionId: string; customText?: string }>;
}

export interface ToolExecutionStep {
  id: string;
  toolName: string;
  status: ExecutionStatus;
  meta?: string;
  parameters: Array<[string, string]>;
  queries?: string[];
  sources?: Array<{ num: number; domain: string; title: string; snippet: string; cite: string }>;
  errorReason?: string;
}

export interface AgentSessionData {
  id: string;
  name: string;
  role: "lead" | "subagent";
  status: NodeStatus;
  phase?: NodePhase;
  goalPrompt: string;
  contextSummary?: string;
  thinkingLines: string[];
  toolSteps: ToolExecutionStep[];
  handoffText?: string;
  citeText?: string;
  subagents?: AgentSessionData[];
}
