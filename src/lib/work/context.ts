import "server-only";
import { allowedSource, scopeEvidence, type Assignment } from "./access";
import { authorizedMemories, MEMORY_LIFETIME } from "./memoryAccess";
import { ensure, found, requireMemory, revisionMatches } from "./protocol";
import { prepareWorkInput } from "./provider";
import type { RunScope } from "./records";
import type { WorkStore } from "./store";

async function reviewParent(tx: WorkStore, reviewer: Assignment, scope: Extract<RunScope, { operation: "review" }>) {
  const run = found(await tx.one("work_agent_runs", { run_id: scope.parentRunId, task_id: scope.taskId, board_item_id: scope.boardItemId }));
  ensure(run.scope.operation === "create_document" && run.operation === "create_document" && run.status === "succeeded" &&
    run.agent_id !== scope.agentId && run.thread_id !== scope.threadId, 403, "INVALID_PARENT", "작성 담당의 초안과 새 검토 갈래를 선택해 주세요.");
  const output = found(await tx.one("work_agent_outputs", { run_id: run.run_id }));
  revisionMatches(scope.parentOutputRevision, output.revision);
  ensure(output.kind === "document" && !["stale", "revoked"].includes(output.state), 403, "PARENT_FORBIDDEN", "허용한 초안을 확인할 수 없습니다.");
  ensure(output.body && Date.parse(output.expires_at) > Date.now() && output.state !== "expired",
    410, "PARENT_EXPIRED", "검토할 작성 결과의 기한이 지났습니다.");
  tx.before(output.expires_at);
  const { ctx, changed } = await scopeEvidence(tx, run.scope, "read");
  ensure(!changed, 409, "EVIDENCE_CHANGED", "작성 근거가 달라졌습니다. 원본을 다시 확인해 주세요.");
  for (const ref of run.scope.excerpts) { await allowedSource(tx, reviewer, ref.id, "reference"); }
  const source = await authorizedMemories(tx, ctx, run.scope);
  ensure(!source.summary, 403, "PRIVATE_SUMMARY", "다른 담당에게 검토를 요청하려면 비공개 요약을 제외하고 새 초안을 작성해 주세요.");
  if (source.decisions.length) {
    await authorizedMemories(tx, reviewer, { ...scope, memoryRefs: source.decisions });
  }
  return { id: run.run_id, revision: output.revision, text: output.body };
}

export async function scopeInput(tx: WorkStore, scope: RunScope, check: "before" | "decision" | "read" | "finish" = "before") {
  if (check !== "read" && (scope.memoryRefs?.length || scope.operation === "review")) { requireMemory(tx.owner); }
  const base = await scopeEvidence(tx, scope, check);
  const parent = scope.operation === "review" ? await reviewParent(tx, base.ctx, scope) : undefined;
  const memory = await authorizedMemories(tx, base.ctx, scope);
  return { ...base, ...memory, parent };
}

export async function approvedRequest(tx: WorkStore, scope: RunScope, prompt: string, sending = false) {
  const { selection, references, decisions, parent, summary } = await scopeInput(tx, scope);
  const base = { prompt, references, decisions };
  const prepared = prepareWorkInput(scope.operation === "review"
    ? { ...base, operation: "review", parent: found(parent) }
    : scope.operation === "revise_document"
      ? { ...base, operation: "revise_document", selection, summary: summary?.item }
      : { ...base, operation: "create_document", summary: summary?.item });
  if (sending && summary) {
    const dates = summary.parts.sources.flatMap(source => source.valid_until ? [Date.parse(source.valid_until)] : []);
    const deadline = Math.min(Date.now() + MEMORY_LIFETIME, ...dates);
    if (deadline > Date.parse(summary.record.expires_at!)) {
      tx.put("work_agent_memories", { ...summary.record, expires_at: new Date(deadline).toISOString() });
    }
  }
  return prepared;
}
