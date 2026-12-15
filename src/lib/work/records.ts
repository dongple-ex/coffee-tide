import type { WatchSelector } from "./watchCompare";
import type { WorkRange } from "../canvas/workEditorText";
import type { prepareWorkInput } from "./provider";

export type Operation = "revise_document" | "create_document" | "review";
export type Permission = Operation | "use_memory" | "observe";
export type Role = "writer" | "reviewer";
export type RunStatus = "queued" | "claimed" | "running" | "succeeded" | "cancelled" | "failed" | "discarded" | "unknown";
export interface Agent {
  agent_id: string;
  name: string;
  role: Role;
  executor: "kanana";
  status: "active" | "paused" | "draft";
  revision: number;
  persona_id: string | null;
}
export interface Binding {
  task_id: string;
  agent_id: string;
  board_item_id: string;
  status: "active" | "paused" | "revoked";
  permissions: Permission[];
  revision: number;
}
export interface Source {
  task_id: string;
  agent_id: string;
  source_id: string;
  purpose: "origin" | "reference" | "both";
  policy_version: number;
  binding_revision: number;
}
export interface Reference extends WorkRange {
  id: string;
  revision: number;
}
export interface Excerpt extends Reference {
  hash: string;
  tokenHash: string;
}
export interface Selection extends WorkRange {
  cardId: string;
  documentId: string;
  documentHash: string;
  selectionHash: string;
}
export interface VersionRef { id: string; revision: number }
export interface MemoryRecord {
  memory_id: string;
  task_id: string;
  agent_id: string;
  revision: number;
  kind: "decision" | "summary";
  state: "candidate" | "confirmed" | "stale" | "discarded" | "revoked" | "expired";
  content: string | null;
  decision_key: string | null;
  thread_id: string | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  expires_at: string | null;
  allow_model_use: boolean;
  reason: string | null;
}
export interface MemorySource {
  memory_id: string;
  memory_revision: number;
  source_kind: "item" | "output" | "user";
  source_id: string;
  source_revision: number;
  valid_until: string | null;
}
export interface MemoryShare {
  memory_id: string;
  memory_revision: number;
  task_id: string;
  recipient_agent_id: string;
  binding_revision: number;
}
export type RunScope = {
  memoryRefs?: VersionRef[];
  taskId: string;
  boardItemId: string;
  agentId: string;
  threadId: string;
  expectedVersions: { board: number; binding: number; policy: number };
  agentRevision: number;
  excerpts: Excerpt[];
} & ({ operation: "revise_document"; target: Selection; origin: Reference } |
  { operation: "create_document"; target?: never; origin?: never } |
  { operation: "review"; parentRunId: string; parentOutputRevision: number; target?: never; origin?: never });
export interface Grant {
  grant_id: string;
  request_id: string;
  operation: Operation;
  fingerprint: string;
  scope: RunScope;
  expires_at: string;
  consumed_at: string | null;
}
export interface DeviceScope {
  executionTarget: "device";
  executor: "codex_cli" | "claude_cli";
  channel: "web";
  resultMode: "document";
  deviceId: string;
  deviceGeneration: number;
  model: string;
  accountGeneration: number;
  billingRevision: number;
  billingMode: "subscription";
  confirmUnknownRemaining: boolean;
  preparedHash: string;
  approvalHash: string;
  bytes: number;
  deadlineAt: string;
  draftRef?: Record<string, unknown>;
}

export interface Run {
  execution_target?: "server" | "device";
  run_id: string;
  task_id: string;
  board_item_id: string;
  agent_id: string;
  thread_id: string;
  operation: Operation;
  request_id: string;
  fingerprint: string;
  scope: RunScope & { notification?: string; executionTarget?: "server" | "device" } & Partial<Omit<DeviceScope, "executionTarget">>;
  grant_id: string | null;
  prompt: string | null;
  status: RunStatus;
  revision: number;
  attempt: number;
  available_at: string;
  lease_id: string | null;
  lease_until: string | null;
  started_at: string | null;
  cancel_requested_at: string | null;
  finished_at: string | null;
  reason: string | null;
  delivery: ReturnType<typeof prepareWorkInput>["delivery"] | null;
}
export interface Output {
  run_id: string;
  revision: number;
  kind: "proposal" | "document" | "review";
  expires_at: string;
  provider: string;
  body: string | null;
  evidence: Reference[];
  state: "pending" | "attached" | "needs_review" | "accepted" | "dismissed" | "stale" | "revoked" | "expired";
  decision_id: string | null;
  applied_at: string | null;
  read_at: string | null;
}
export interface Receipt {
  operation: string;
  request_id: string;
  target_id: string;
  fingerprint: string;
  revision: number;
  receipt: Record<string, unknown>;
}
export interface Watch {
  rule_id: string;
  task_id: string;
  board_item_id: string;
  agent_id: string;
  source_id: string;
  type: "source_revision";
  selector: WatchSelector;
  action: "notify";
  status: "active" | "paused" | "retired" | "revoked";
  revision: number;
  binding_revision: number;
  agent_revision: number;
  last_source_version: number;
  last_fingerprint: string;
  last_attempt_at: string;
  last_success_at: string;
  last_error: string | null;
  gap: boolean;
}
export interface WatchDecision {
  event_key: string;
  rule_id: string;
  rule_revision: number;
  agent_id?: string;
  board_item_id?: string;
  source_id: string;
  source_version: number;
  decision: "ignored" | "notified";
  reason: string;
  policy_version: number;
  observed_at: string;
  run_id: null;
}
export interface WorkAlert {
  alert_id: string;
  event_key: string;
  task_id: string;
  state: "unread" | "read" | "dismissed";
  revision: number;
  from_version: number;
  to_version: number;
  read_at: string | null;
  dismissed_at: string | null;
  affected_memory_ids: string[];
  gap: boolean;
}
export interface Tables {
  work_agent_watches: Watch;
  work_agent_decisions: WatchDecision;
  work_alerts: WorkAlert;
  work_agent_memories: MemoryRecord;
  work_memory_sources: MemorySource;
  work_memory_shares: MemoryShare;
  work_agents: Agent;
  work_agent_bindings: Binding;
  work_agent_sources: Source;
  work_input_grants: Grant;
  work_agent_runs: Run;
  work_agent_outputs: Output;
  work_request_receipts: Receipt;
}
export type Stored<T> = T & { created_at: string; updated_at: string };
