import { generateId } from "@/lib/ids";
import { workHash, workList, workRequest, type RevisionRef, type WorkBinding, type WorkRun } from "./client";
import type { DraftScope } from "./draftClient";

export interface WorkAgent extends WorkBinding {
  role: "writer" | "reviewer";
  name: string;
  status: "active" | "paused" | "draft";
  bindingStatus: "active" | "paused" | "unbound" | "revoked";
  permissions: string[];
  sourceRefs: RevisionRef[];
  personaId?: string;
}
export interface WorkDirectory {
  items: WorkAgent[]; memoryEnabled: boolean; hasMemories: boolean; watchEnabled?: boolean; hasWatches?: boolean;
}
export interface WorkMemory {
  memoryId: string;
  taskId: string;
  agentId: string;
  revision: number;
  kind: "decision" | "summary";
  state: "candidate" | "confirmed" | "stale" | "revoked" | "expired" | "discarded";
  threadId?: string | null;
  content?: string;
  decisionKey?: string | null;
  sharedWithAgentIds: string[];
  sourceRefs: (RevisionRef & { currentRevision?: number })[];
  sourceRunId?: string;
  sourceOutputRevision?: number;
  allowModelUse: boolean;
  usable: boolean;
  reason?: string | null;
  expiresAt?: string | null;
  confirmedAt?: string | null;
}
export interface MemoryChoice { threadId?: string; refs: RevisionRef[] }
export const noMemory: MemoryChoice = { refs: [] };

export async function directory({ owner, taskId, boardItemId }: DraftScope, signal: AbortSignal) {
  const query = new URLSearchParams({ taskId, boardItemId });
  const all: WorkAgent[] = [];
  const cursors = new Set<string>();
  while (!signal.aborted) {
    const page = await workRequest<WorkDirectory & { nextCursor?: string }>(owner, "/api/work-agents?" + query, { signal });
    signal.throwIfAborted();
    all.push(...page.items);
    if (!page.nextCursor) {
      return { memoryEnabled: !!page.memoryEnabled, hasMemories: !!page.hasMemories, items: all,
        watchEnabled: page.watchEnabled, hasWatches: page.hasWatches };
    }
    if (cursors.has(page.nextCursor)) { throw new Error("담당 목록을 새로고침해 주세요."); }
    cursors.add(page.nextCursor);
    query.set("cursor", page.nextCursor);
  }
  throw signal.reason;
}

export async function memories(scope: DraftScope, agent: WorkBinding, signal: AbortSignal, threadId?: string) {
  const rows = await workList<WorkMemory>(scope.owner, "/api/work-memories",
    { taskId: scope.taskId, agentId: agent.agentId, ...(threadId ? { threadId } : {}) }, signal);
  signal.throwIfAborted();
  return rows.filter(row => row.taskId === scope.taskId && (row.agentId === agent.agentId ||
    (row.kind === "decision" && row.state === "confirmed" && row.sharedWithAgentIds.includes(agent.agentId))));
}

export function eligibleMemory(row: WorkMemory, agent: WorkBinding, threadId?: string) {
  if (!row.usable || row.state !== "confirmed" || !row.content || !row.allowModelUse ||
    !agent.permissions?.includes("use_memory")) { return false; }
  if (agent.role === "reviewer") {
    return row.kind === "decision" && row.agentId !== agent.agentId && row.sharedWithAgentIds.includes(agent.agentId);
  }
  return row.agentId === agent.agentId && (row.kind === "decision" || (!!threadId && row.threadId === threadId));
}

export function validateChoices(rows: WorkMemory[], agent: WorkBinding, choice: MemoryChoice) {
  const selected = choice.refs.map(ref => rows.find(row => row.memoryId === ref.id && row.revision === ref.revision &&
    eligibleMemory(row, agent, choice.threadId)));
  if (selected.includes(undefined) || new Set(choice.refs.map(ref => ref.id)).size !== choice.refs.length ||
    selected.filter(row => row?.kind === "summary").length > 1 || selected.filter(row => row?.kind === "decision").length > 10 ||
    (agent.role === "reviewer" && choice.threadId)) {
    throw new Error("선택한 기억의 개정 또는 공유 범위가 달라졌습니다. 최신 내용을 확인하고 다시 선택해 주세요.");
  }
}

export async function checkChoices(scope: DraftScope, agent: WorkBinding, choice: MemoryChoice, signal: AbortSignal) {
  if (!choice.refs.length) { return; }
  validateChoices(await memories(scope, agent, signal, choice.threadId), agent, choice);
}

export function evidenceRefs(run: WorkRun): RevisionRef[] {
  const sources = new Map<string, number>();
  for (const { id, revision } of run.output?.evidence ?? []) {
    if (sources.has(id) && sources.get(id) !== revision) { throw new Error("원본 판 번호를 다시 확인해 주세요."); }
    sources.set(id, revision);
  }
  return Array.from(sources, ([id, revision]) => ({ id, revision }));
}

type Identity = { fingerprint: string; requestId: string; id: string };
export function changeTracker() {
  let last: Identity | undefined;
  return async (path: string, body: unknown, id?: string) => {
    const fingerprint = await workHash(JSON.stringify([path, body, id]));
    if (last?.fingerprint !== fingerprint) {
      last = { fingerprint, requestId: generateId("work-request"), id: id ?? generateId("work-entry") };
    }
    return last;
  };
}

export async function saveMemory(scope: DraftScope, agentId: string, revision: number, update: object,
  signal: AbortSignal, identify: ReturnType<typeof changeTracker>, memoryId?: string) {
  const input = { taskId: scope.taskId, agentId, expectedRevision: revision, ...update };
  const { id, requestId } = await identify("memory", input, memoryId);
  signal.throwIfAborted();
  return workRequest<WorkMemory>(scope.owner, "/api/work-memories/" + encodeURIComponent(id), {
    method: "PUT", signal, body: { ...input, requestId },
  });
}

export async function discardMemory(scope: DraftScope, row: WorkMemory,
  signal: AbortSignal, identify: ReturnType<typeof changeTracker>) {
  const { requestId } = await identify("discard", row.revision, row.memoryId);
  signal.throwIfAborted();
  return workRequest(scope.owner, "/api/work-memories/" + encodeURIComponent(row.memoryId), {
    method: "DELETE", signal, headers: { "If-Match": String(row.revision), "Idempotency-Key": requestId },
  });
}
