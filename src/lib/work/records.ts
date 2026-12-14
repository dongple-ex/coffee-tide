import type { WorkRange } from "../canvas/workEditorText";
import type { prepareWorkInput } from "./provider";

export type Operation = "revise_document" | "create_document";
export type Role = "writer";
export type RunStatus = "queued" | "claimed" | "running" | "succeeded" | "cancelled" | "failed" | "discarded" | "unknown";
export interface Agent {
  agent_id: string;
  name: string;
  role: Role;
  executor: "kanana";
  status: "active" | "paused";
  revision: number;
  persona_id: string | null;
}
export interface Binding {
  task_id: string;
  agent_id: string;
  board_item_id: string;
  status: "active" | "paused";
  permissions: Operation[];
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
export type RunScope = {
  taskId: string;
  boardItemId: string;
  agentId: string;
  threadId: string;
  expectedVersions: { board: number; binding: number; policy: number };
  agentRevision: number;
  excerpts: Excerpt[];
} & ({ operation: "revise_document"; target: Selection; origin: Reference } |
  { operation: "create_document"; target?: never; origin?: never });
export interface Grant {
  grant_id: string;
  request_id: string;
  operation: Operation;
  fingerprint: string;
  scope: RunScope;
  expires_at: string;
  consumed_at: string | null;
}
export interface Run {
  run_id: string;
  task_id: string;
  board_item_id: string;
  agent_id: string;
  thread_id: string;
  operation: Operation;
  request_id: string;
  fingerprint: string;
  scope: RunScope & { notification?: string };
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
  kind: "proposal" | "document";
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
export interface Tables {
  work_agents: Agent;
  work_agent_bindings: Binding;
  work_agent_sources: Source;
  work_input_grants: Grant;
  work_agent_runs: Run;
  work_agent_outputs: Output;
  work_request_receipts: Receipt;
}
export type Stored<T> = T & { created_at: string; updated_at: string };
