import { noMemory, type MemoryChoice } from "./memoryClient";
import { readBoard } from "@/lib/canvas/workCanvas";
import type { WorkspaceItem } from "@/lib/data/contracts";
import {
  byteLength, panelKey, requestIdentity, workHash, workList, workRequest,
  type PanelDraft, type WorkBinding, type WorkExcerpt, type WorkRun,
} from "./client";

export interface DraftScope { owner: string; taskId: string; boardItemId: string }
export type Attachment = "pending" | "needs_review" | "attached";
export interface AttachReply {
  runId: string; attachment: Attachment; cardId?: string; documentId?: string; boardVersion?: number;
  reason?: string; board?: WorkspaceItem;
}

export function draftKey({ owner, taskId, boardItemId }: DraftScope, agentId?: string) {
  const key = panelKey({ ownerScope: owner, taskId, boardItemId, cardId: "", documentId: "" });
  return agentId === undefined ? key : key + ":" + JSON.stringify(["create_document", agentId]);
}

export async function draftReceipts(scope: DraftScope, agentId: string, signal: AbortSignal) {
  const { owner, taskId, boardItemId } = scope;
  const rows = await workList<WorkRun>(owner, "/api/work-runs", {
    taskId, boardItemId, agentId, operation: "create_document", statusOnly: "1",
  }, signal);
  return rows.filter(row => row.agentId === agentId && draftInBoard(row, scope));
}

export function draftInBoard(run: WorkRun, scope: DraftScope) {
  return run.operation === "create_document" && !run.target && run.taskId === scope.taskId &&
    run.boardItemId === scope.boardItemId && (!run.output || run.output.kind === "document");
}

export function draftPath(id: string) { return "/api/work-runs/" + encodeURIComponent(id); }

export function draftPending(run: WorkRun) {
  return ["queued", "claimed", "running"].includes(run.status) ||
    (run.status === "succeeded" && run.output?.kind === "document" && run.output.state === "pending");
}

export function matchesDraftCard(board: WorkspaceItem, scope: DraftScope, link: {
  cardId?: string; documentId?: string; boardVersion?: number;
}) {
  if (board.id !== scope.boardItemId || board.sourceRef !== scope.taskId || board.deletedAt ||
    !link.cardId || !link.documentId || !link.boardVersion || board.version < link.boardVersion) { return false; }
  const data = readBoard(board);
  return data?.taskId === scope.taskId && data.cards.some(card =>
    card.id === link.cardId && !card.archived && card.document?.id === link.documentId);
}

export async function draftRequest(scope: DraftScope, version: number, binding: WorkBinding, excerpts: WorkExcerpt[],
  draft: PanelDraft, pushEndpoint?: string, memory: MemoryChoice = noMemory) {
  if (!binding.available || binding.executor !== "kanana" || !draft.prompt.trim() || byteLength(draft.prompt) > 2000 ||
    version < 1 || excerpts.length > (binding.memoryEnabled ? 8 : 5) || new Set(excerpts.map(row => row.id)).size !== excerpts.length ||
    excerpts.some(row => !binding.sourceIds.includes(row.id) || !row.excerptId || byteLength(row.preview) > 3000)) {
    throw new Error("작성 담당과 요청문, 참고할 자료를 다시 확인해 주세요.");
  }
  const payload = {
    operation: "create_document", taskId: scope.taskId, boardItemId: scope.boardItemId, agentId: binding.agentId,
    ...(memory.refs.length ? { memoryRefs: memory.refs } : {}),
    selectedRefs: excerpts.map(({ id, revision, excerptId }) => ({ id, revision, excerptId })),
    expectedVersions: { board: version, binding: binding.bindingRevision, policy: binding.policyVersion },
  };
  const signature = await workHash(JSON.stringify([payload, binding.agentRevision, pushEndpoint, ...(memory.threadId ? [memory.threadId] : [])]));
  const identity = requestIdentity(draft.pending, signature, await workHash(draft.prompt), memory.threadId);
  const shared = { ...payload, requestId: identity.requestId, threadId: identity.threadId };
  return {
    identity,
    grant: { ...shared, confirmed: true },
    submit: (inputGrantId: string) => ({ ...shared, inputGrantId, prompt: draft.prompt, ...(pushEndpoint ? { pushEndpoint } : {}) }),
  };
}

export async function draftDetail(scope: DraftScope, runId: string, signal: AbortSignal) {
  const run = await workRequest<WorkRun>(scope.owner, draftPath(runId) + "?includeBoard=1", { signal });
  signal.throwIfAborted();
  if (run.runId !== runId || !draftInBoard(run, scope)) { throw new Error("이 업무의 초안 결과가 아닙니다."); }
  return run;
}
