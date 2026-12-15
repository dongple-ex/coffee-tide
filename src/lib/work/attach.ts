import "server-only";
import { addWorkCard, assertBoardSize, withBoard } from "../canvas/workCanvas";
import type { WorkspaceItem } from "../data/contracts";
import { taskBoard } from "./access";
import { scopeInput } from "./context";
import { previousDraft } from "./localDraftServer";
import { ensure, exact, fingerprint, found, integer, requireEnabled, revisionMatches, WorkError, type Data } from "./protocol";
import type { Output, Run } from "./records";
import { available, transaction, type WorkStore } from "./store";

export function documentKeys(runId: string) {
  return { cardId: "work-card:" + runId, documentId: "work-doc:" + runId };
}

export function newDocument(item: WorkspaceItem, board: Awaited<ReturnType<typeof taskBoard>>["board"],
  runId: string, content: string, at: string) {
  const { cardId, documentId } = documentKeys(runId);
  const firstLine = content.trim().split(/\r?\n/, 1)[0].replace(/^#+\s*/, "").trim();
  const title = Array.from(firstLine || "새 초안").slice(0, 60).join("");
  const { cards } = addWorkCard(board, {
    kind: "document", id: cardId, title,
    document: { id: documentId, title, type: "doc", content, createdAt: at, updatedAt: at },
  });
  const updated = { ...board, cards, updatedAt: at };
  const next = withBoard(item, updated);
  assertBoardSize(updated, { mutations: [{ mutationId: runId, itemId: item.id, baseVersion: item.version,
    operation: "upsert", payload: next, createdAt: at }] });
  return next;
}

function hold(tx: WorkStore, run: Run, output: Output, reason: string) {
  if (output.state !== "needs_review" || run.reason !== reason) {
    tx.put("work_agent_outputs", { ...output, state: "needs_review" });
    tx.put("work_agent_runs", { ...run, revision: run.revision + 1, reason });
  }
  return { runId: run.run_id, attachment: "needs_review", reason };
}

async function attach(tx: WorkStore, runId: string, input?: Data, issue?: string) {
  if (input) {
    exact(input, ["expectedStatus", "outputRevision"]);
    ensure(["pending", "attached", "needs_review"].includes(String(input.expectedStatus)));
  }
  const run = found(await tx.one("work_agent_runs", { run_id: runId }));
  ensure(run.operation !== "review", 422, "READ_ONLY_RESULT", "검토 의견은 문서를 변경할 수 없습니다.");
  ensure(run.status === "succeeded" && run.operation === "create_document" && run.scope.operation === run.operation,
    409, "NOT_DOCUMENT", "완료된 새 초안만 원래 업무에 연결할 수 있습니다.");
  const output = found(await tx.one("work_agent_outputs", { run_id: runId }));
  ensure(output.kind === "document", 409, "NOT_DOCUMENT", "초안 결과를 확인해 주세요.");
  if (input) { revisionMatches(integer(input.outputRevision), output.revision); }
  const key = { operation: "attach", request_id: runId };
  const prior = await tx.one("work_request_receipts", key);
  if (prior || output.state === "attached") {
    await taskBoard(tx, run.task_id, run.board_item_id);
    return { ...prior?.receipt, ...documentKeys(runId), runId, attachment: "attached", repeated: true };
  }
  requireEnabled(tx.owner);
  ensure(!!output.body && output.state !== "expired", 410, "EXPIRED", "결과 보관 기한이 지났습니다.");
  tx.before(output.expires_at);
  ensure(["pending", "needs_review"].includes(output.state) && (!input || input.expectedStatus === output.state),
    409, "STATE_CHANGED", "초안 연결 상태가 바뀌었습니다. 작업함을 다시 열어 주세요.");
  if (!input && !issue && output.state === "needs_review") {
    return { runId, attachment: output.state, reason: run.reason };
  }
  let verified;
  try {
    verified = await scopeInput(tx, run.scope, "read");
    if (run.scope.executionTarget === "device" && run.scope.draftRef) {
      await previousDraft(tx, verified.ctx, run.scope, run.scope.draftRef);
    }
  } catch (error) {
    if (!input && run.scope.executionTarget === "device" && run.scope.draftRef && error instanceof WorkError &&
        [409, 410, 422].includes(error.status) && error.code !== "ASSIGNMENT_CHANGED") {
      return hold(tx, run, output, error.code);
    }
    if (input || !(error instanceof WorkError) || !([403, 404].includes(error.status) || error.code === "ASSIGNMENT_CHANGED")) {
      throw error;
    }
    tx.put("work_agent_outputs", { ...output, state: "revoked", body: null, evidence: [] });
    tx.put("work_agent_runs", { ...run, revision: run.revision + 1, reason: error.code });
    return { runId, attachment: "revoked", reason: error.code };
  }
  const { ctx, changed } = verified;
  if (!input && run.scope.executionTarget === "device" && ctx.item.version !== run.scope.expectedVersions.board) {
    return hold(tx, run, output, "DOCUMENT_CHANGED");
  }
  if (changed || issue) { return hold(tx, run, output, changed ? "SOURCE_CHANGED" : found(issue)); }
  const { cardId, documentId } = documentKeys(runId);
  if (ctx.board.cards.some(card => card.id === cardId || card.document?.id === documentId)) {
    return hold(tx, run, output, "CARD_EXISTS");
  }
  const attachedAt = new Date().toISOString();
  let next;
  try {
    next = newDocument(ctx.item, ctx.board, runId, output.body, attachedAt);
  } catch (error) {
    if (error instanceof Error && /210,000|262,144/.test(error.message)) { return hold(tx, run, output, "BOARD_TOO_LARGE"); }
    throw error;
  }
  const receipt = { runId, taskId: run.task_id, boardItemId: run.board_item_id, cardId, documentId,
    boardVersion: ctx.item.version + 1, attachedAt };
  tx.writeBoard(next, cardId, documentId, ctx.item.version, runId);
  tx.put("work_agent_outputs", { ...output, state: "attached", applied_at: attachedAt });
  tx.put("work_request_receipts", { ...key, target_id: runId, revision: receipt.boardVersion,
    fingerprint: fingerprint({ runId, revision: output.revision }), receipt });
  return { ...receipt, attachment: "attached", repeated: false };
}

export async function attachDocument(owner: string, runId: string, input?: Data) {
  try {
    const { value, board } = await transaction(owner, tx => attach(tx, runId, input));
    return { ...value, board };
  } catch (error) {
    if (!(error instanceof WorkError) || !["DOCUMENT_CHANGED", "WRITE_FAILED", "REVISION_CHANGED"].includes(error.code)) { throw error; }
    return (await transaction(owner, tx => attach(tx, runId, input, error.code))).value;
  }
}

export async function recoverDocuments(owner: string, requested?: string[]) {
  const ids = requested ?? (await transaction(owner, async tx => {
    requireEnabled(owner);
    const pending: string[] = [];
    const now = new Date().toISOString();
    for (;;) {
      const batch = available(await tx.db.from("work_agent_outputs").select("run_id").eq("user_id", owner)
        .eq("kind", "document").eq("state", "pending").gt("expires_at", now)
        .order("created_at").order("run_id").range(pending.length, pending.length + 24));
      pending.push(...batch.map(row => row.run_id as string));
      if (batch.length < 25) { return pending; }
    }
  })).value;
  for (const id of ids) {
    try { await attachDocument(owner, id); }
    catch (error) { console.warn("[work] attachment", error instanceof WorkError ? error.code : "UNAVAILABLE"); }
  }
}
