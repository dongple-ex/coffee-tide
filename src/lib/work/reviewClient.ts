import {
  byteLength, requestIdentity, workHash, workList, workRequest,
  type PanelDraft, type WorkExcerpt, type WorkRun,
} from "./client";
import { draftInBoard, draftKey, draftPath, type DraftScope } from "./draftClient";
import { checkChoices, directory, type MemoryChoice, type WorkAgent } from "./memoryClient";

export function reviewInBoard(run: WorkRun, scope: DraftScope) {
  return run.operation === "review" && !run.target && run.taskId === scope.taskId &&
    run.boardItemId === scope.boardItemId && (!run.output || run.output.kind === "review");
}

export function reviewKey(scope: DraftScope, parent: WorkRun) {
  return draftKey(scope) + ":review:" + JSON.stringify([parent.runId, parent.output?.revision]);
}

export function reviewers(agents: WorkAgent[]) {
  return agents.filter(agent => agent.role === "reviewer" && agent.status === "active" && agent.bindingStatus === "active" &&
    agent.permissions.includes("review") && !agent.permissions.some(p => p === "draft" || p === "suggest"));
}

export async function reviewList(scope: DraftScope, signal: AbortSignal) {
  const rows = await workList<WorkRun>(scope.owner, "/api/work-runs",
    { taskId: scope.taskId, boardItemId: scope.boardItemId, operation: "review" }, signal);
  signal.throwIfAborted();
  return rows.filter(row => reviewInBoard(row, scope));
}

export async function reviewDetail(scope: DraftScope, row: WorkRun, signal: AbortSignal) {
  const run = await workRequest<WorkRun>(scope.owner, draftPath(row.runId), { signal });
  signal.throwIfAborted();
  if (run.runId !== row.runId || !reviewInBoard(run, scope) || run.parentRunId !== row.parentRunId ||
    run.parentOutputRevision !== row.parentOutputRevision || run.output?.revision !== row.output?.revision ||
    run.agentId !== row.agentId) {
    throw new Error("검토 대상 또는 결과가 변경되었습니다. 목록을 새로고침해 주세요.");
  }
  return run;
}

export function canReview(scope: DraftScope, parent: WorkRun) {
  return draftInBoard(parent, scope) && parent.status === "succeeded" && parent.output?.body &&
    Date.parse(parent.output.expiresAt) > Date.now() && ["pending", "needs_review", "attached"].includes(parent.output.state);
}

export async function reviewRequest(scope: DraftScope, version: number, parent: WorkRun, reviewer: WorkAgent,
  excerpts: WorkExcerpt[], memory: MemoryChoice, draft: PanelDraft, signal: AbortSignal) {
  if (parent.delivery?.summary || !canReview(scope, parent) || !parent.output || !reviewers([reviewer]).length || !reviewer.available ||
    reviewer.agentId === parent.agentId || reviewer.executor !== "kanana" || !draft.prompt.trim() ||
    byteLength(draft.prompt) > 2000 || version < 1 || memory.threadId || excerpts.length > 8 ||
    new Set(excerpts.map(row => row.id)).size !== excerpts.length ||
    excerpts.some(row => !reviewer.sourceIds.includes(row.id) || !row.excerptId || byteLength(row.preview) > 3000)) {
    throw new Error("작성 결과와 검토 담당의 배정 범위를 확인해 주세요.");
  }
  const settings = await directory(scope, signal);
  const current = reviewers(settings.items).find(row => row.agentId === reviewer.agentId);
  if (!settings.memoryEnabled || !current?.available || current.agentRevision !== reviewer.agentRevision ||
    current.bindingRevision !== reviewer.bindingRevision || current.policyVersion !== reviewer.policyVersion ||
    excerpts.some(row => !current.sourceRefs.some(ref => ref.id === row.id && ref.revision === row.revision))) {
    throw new Error("검토 담당이나 허용 자료가 변경되었습니다. 다시 선택해 주세요.");
  }
  const original = await workRequest<WorkRun>(scope.owner, draftPath(parent.runId), { signal });
  signal.throwIfAborted();
  if (original.delivery?.summary || !canReview(scope, original) || original.runId !== parent.runId || original.agentId !== parent.agentId ||
    original.output?.revision !== parent.output.revision || original.output.body !== parent.output.body) {
    throw new Error("선택한 작성 결과의 개정이나 본문이 변경되었습니다. 결과를 다시 열어 주세요.");
  }
  await checkChoices(scope, current, memory, signal);
  const payload = {
    operation: "review", taskId: scope.taskId, boardItemId: scope.boardItemId, agentId: current.agentId,
    parentRunId: parent.runId, parentOutputRevision: parent.output.revision,
    selectedRefs: excerpts.map(({ id, revision, excerptId }) => ({ id, revision, excerptId })),
    memoryRefs: memory.refs, expectedVersions: { board: version, binding: current.bindingRevision, policy: current.policyVersion },
  };
  const signature = await workHash(JSON.stringify([payload, current.agentRevision]));
  const identity = requestIdentity(draft.pending, signature, await workHash(draft.prompt));
  signal.throwIfAborted();
  if (identity.threadId === parent.threadId) { throw new Error("검토할 새 갈래를 확인해 주세요."); }
  const shared = { ...payload, requestId: identity.requestId, threadId: identity.threadId };
  return {
    identity,
    grant: { ...shared, confirmed: true },
    submit: (inputGrantId: string) => ({ ...shared, inputGrantId, prompt: draft.prompt }),
  };
}
