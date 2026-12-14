import "server-only";
import { applyWorkChange, documentHash } from "../canvas/workEditor";
import { taskBoard } from "./access";
import { scopeInput } from "./context";
import { ensure, exact, fingerprint, found, hashValue, id, integer, requireEnabled, revisionMatches, WorkError, type Data } from "./protocol";
import type { WorkStore } from "./store";

export async function decide(tx: WorkStore, runId: string, body: Data) {
  const decision = body.decision;
  ensure(decision === "accept" || decision === "dismiss");
  const keys = ["decisionId", "decision", "outputRevision"];
  exact(body, decision === "accept" ? [...keys, "expectedBoardVersion", "documentHash"] : keys);
  const decisionId = id(body.decisionId, 160);
  const outputRevision = integer(body.outputRevision);
  const digest = fingerprint({ runId, ...body });
  const key = { operation: "decision", request_id: decisionId };
  const prior = await tx.one("work_request_receipts", key);
  const run = found(await tx.one("work_agent_runs", { run_id: runId }));
  ensure(run.operation !== "review", 422, "READ_ONLY_RESULT", "검토 의견은 문서를 변경할 수 없습니다.");
  const scope = run.scope;
  ensure(run.status === "succeeded" && run.operation === "revise_document" && scope.operation === "revise_document", 409, "NOT_PROPOSAL", "수정 제안만 수락할 수 있습니다.");
  if (prior) {
    ensure(prior.fingerprint === digest && prior.target_id === runId, 409, "REQUEST_KEY_REUSED", "이미 사용한 결정 번호입니다.");
    await taskBoard(tx, run.task_id, run.board_item_id);
    return { receipt: prior.receipt, repeated: true };
  }
  requireEnabled(tx.owner);
  const output = found(await tx.one("work_agent_outputs", { run_id: runId }));
  revisionMatches(outputRevision, output.revision);
  ensure(output.kind === "proposal" && !output.decision_id && output.state === "pending",
    409, "ALREADY_DECIDED", "이미 처리한 제안입니다. 저장된 결정과 시각을 확인해 주세요.");
  tx.before(output.expires_at);
  const { ctx, selected } = await scopeInput(tx, scope, "decision");
  const { document } = found(selected);
  const target = scope.target;
  const at = new Date().toISOString();
  const accepted = decision === "accept";
  const state = accepted ? "accepted" : "dismissed";
  let version = ctx.item.version;
  let afterHash = target.documentHash;
  if (accepted) {
    const expected = integer(body.expectedBoardVersion);
    ensure(hashValue(body.documentHash) === target.documentHash && expected <= version &&
      expected >= scope.expectedVersions.board, 409, "DOCUMENT_CHANGED", "수락할 문서가 달라졌습니다.");
    ensure(output.body, 410, "EXPIRED", "제안 본문을 찾을 수 없습니다.");
    const content = document.content.slice(0, target.start) + output.body + document.content.slice(target.end);
    ensure(content !== document.content, 409, "NO_CHANGE", "제안이 원문과 같습니다.");
    const draft = { ...document, content };
    const workTarget = { ownerScope: tx.owner, taskId: run.task_id, boardItemId: run.board_item_id,
      cardId: target.cardId, documentId: target.documentId };
    let next;
    try {
      next = applyWorkChange([ctx.task, ctx.item], tx.owner, { target: workTarget, baseVersion: version,
        base: document, draft, action: "edit" });
    } catch (error) {
      if (error instanceof Error && /210,000|262,144/.test(error.message)) {
        throw new WorkError(413, "BOARD_TOO_LARGE", error.message);
      }
      throw new WorkError(409, "DOCUMENT_CHANGED", "최신 보드를 확인해 주세요.");
    }
    tx.writeBoard(next, target.cardId, target.documentId, expected);
    afterHash = await documentHash(draft);
    version++;
  }
  const receipt = {
    runId, taskId: run.task_id, boardItemId: run.board_item_id, cardId: target.cardId, documentId: target.documentId,
    decisionId, decision, state, outputRevision, boardVersion: version, decidedAt: at,
    beforeHash: target.documentHash, afterHash,
  };
  tx.put("work_agent_outputs", { ...output, state, decision_id: decisionId, applied_at: accepted ? at : null });
  tx.put("work_request_receipts", { ...key, target_id: runId, revision: version, fingerprint: digest, receipt });
  return { receipt, repeated: false };
}
