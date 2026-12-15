import "server-only";
import { randomUUID } from "node:crypto";
import { addWorkCard, boardFits, withBoard } from "../canvas/workCanvas";
import { workReferences } from "../canvas/workAccess";
import { documentHash } from "../canvas/workEditor";
import { safeRange } from "../canvas/workEditorText";
import type { Assignment } from "./access";
import { localDraftEnabled } from "./agents";
import { documentKeys } from "./attach";
import { scopeInput } from "./context";
import { selected, verifiedExcerpts } from "./grants";
import { ensure, exact, fingerprint, hashValue, id, integer, literal, memoryEnabled, POLICY_VERSION, revisionMatches, sha, type Data } from "./protocol";
import type { RunScope } from "./records";
import { serverRun } from "./runs";
import type { WorkStore } from "./store";

export async function previousDraft(tx: WorkStore, ctx: Assignment, scope: RunScope, value: unknown) {
  const ref = exact(value, ["runId", "outputRevision", "cardId", "documentId", "documentHash", "start", "end", "selectionHash"]);
  const runId = id(ref.runId);
  const { cardId, documentId } = documentKeys(runId);
  ensure(cardId === ref.cardId && documentId === ref.documentId, 403, "INVALID_PARENT", "저장한 초안을 다시 선택해 주세요.");
  const [run, output, receipt] = await Promise.all([
    tx.one("work_agent_runs", { run_id: runId, task_id: scope.taskId, board_item_id: scope.boardItemId, agent_id: scope.agentId }),
    tx.one("work_agent_outputs", { run_id: runId }),
    tx.one("work_request_receipts", { operation: "attach", request_id: runId }),
  ]);
  ensure(run && (serverRun(run) || (run.scope.executionTarget === "device" && run.scope.resultMode === "document")) &&
    run.status === "succeeded" && run.operation === "create_document" &&
    run.scope.operation === "create_document" && run.scope.taskId === scope.taskId && run.scope.boardItemId === scope.boardItemId &&
    run.scope.agentId === scope.agentId && output?.kind === "document" && output.state === "attached" && output.body,
    403, "INVALID_PARENT", "이 업무와 작성 담당의 연결된 초안을 확인해 주세요.");
  revisionMatches(integer(ref.outputRevision), output.revision);
  tx.before(output.expires_at);
  const link = receipt?.receipt;
  ensure(receipt && receipt.target_id === runId && receipt.fingerprint === fingerprint({ runId, revision: output.revision }) &&
    link?.runId === runId && link.taskId === scope.taskId && link.boardItemId === scope.boardItemId &&
    link.cardId === cardId && link.documentId === documentId && link.boardVersion === receipt.revision &&
    receipt.revision <= scope.expectedVersions.board, 409, "DOCUMENT_CHANGED", "원래 보드에 연결된 초안을 다시 확인해 주세요.");
  const previous = run.scope;
  ensure(previous.agentRevision === scope.agentRevision && previous.expectedVersions.binding === scope.expectedVersions.binding &&
    previous.expectedVersions.policy === scope.expectedVersions.policy,
    409, "ASSIGNMENT_CHANGED", "이전 초안의 담당이나 자료 배정이 변경되었습니다.");
  const evidence = previous.excerpts.map(({ id, revision, start, end }) => ({ id, revision, start, end }));
  ensure(!previous.memoryRefs?.length && !run.delivery?.summary && !run.delivery?.decisions?.length &&
    Array.isArray(output.evidence) && fingerprint(output.evidence) === fingerprint(evidence) &&
    previous.excerpts.every(origin => scope.excerpts.some(current => origin.id === current.id && origin.revision === current.revision &&
      origin.start === current.start && origin.end === current.end && origin.hash === current.hash)),
    403, "EVIDENCE_REQUIRED", "이전 초안의 근거를 같은 범위로 선택해 주세요. 기억을 사용한 초안은 지원하지 않습니다.");
  const card = ctx.board.cards.find(row => row.id === cardId);
  const hash = hashValue(ref.documentHash);
  ensure(card?.document && !card.archived && card.document.id === documentId && !card.asset &&
    card.document.content === output.body && await documentHash(card.document) === hash,
    409, "DOCUMENT_CHANGED", "저장한 초안과 현재 문서가 다릅니다. 자료를 다시 확인해 주세요.");
  const links = await workReferences(tx.db, tx.owner, documentId);
  ensure(links.length === 1 && links[0].taskId === scope.taskId && links[0].boardItemId === scope.boardItemId &&
    links[0].cardId === cardId && !links[0].archived, 409, "DOCUMENT_SHARED", "이 업무에만 연결된 초안을 선택해 주세요.");
  const start = integer(ref.start, 0);
  const end = integer(ref.end);
  ensure((start === 0 && end === output.body.length) || safeRange(output.body, { start, end }),
    422, "INVALID_RANGE", "글자나 서식이 잘리지 않도록 초안 범위를 다시 선택해 주세요.");
  const text = literal(output.body.slice(start, end), 48_000);
  ensure(sha(text) === hashValue(ref.selectionHash), 409, "SELECTION_CHANGED", "선택한 초안의 내용이 달라졌습니다.");
  return { cardId, documentId, documentHash: hash, text };
}

const checkKeys = ["workInputVersion", "taskId", "boardItemId", "agentId", "boardVersion", "agentRevision",
    "bindingRevision", "policyVersion", "selectedRefs", "draftRef"];

export async function verifySelection(tx: WorkStore, input: unknown) {
  ensure(localDraftEnabled(tx.owner), 403, "WORK_CLI_DISABLED", "이 계정에서는 업무용 PC 작성을 사용할 수 없습니다.");
  const body = exact(input, checkKeys);
  ensure(body.workInputVersion === 1);
  const refs = selected(body.selectedRefs);
  ensure(memoryEnabled(tx.owner) || refs.length <= 5, 413, "INPUT_TOO_LARGE", "참고 자료를 5개 이하로 줄여 주세요.");
  const current = {
    taskId: id(body.taskId), boardItemId: id(body.boardItemId), agentId: id(body.agentId), agentRevision: integer(body.agentRevision),
    expectedVersions: { board: integer(body.boardVersion), binding: integer(body.bindingRevision), policy: integer(body.policyVersion) },
  };
  const scope: RunScope = {
    ...current, operation: "create_document", threadId: randomUUID(),
    excerpts: verifiedExcerpts(tx, refs, current, current.agentRevision),
  };
  const { ctx, references } = await scopeInput(tx, scope);
  const draft = body.draftRef === undefined ? undefined : await previousDraft(tx, ctx, scope, body.draftRef);
  return { ctx, references, draft, scope, draftRef: body.draftRef as Data | undefined };
}

export async function localDraftPreview(tx: WorkStore, body: Data) {
  const { cardSaveVersion, ...input } = body;
  ensure(cardSaveVersion === undefined || cardSaveVersion === 1);
  const { references, draft } = await verifySelection(tx, input);
  if (cardSaveVersion === 1) {
    const probe = await tx.db.rpc("work_commit_local_card", {
      p_user: tx.owner, p_revision: null, p_items: [], p_changes: [], p_board: { probe: 1 }, p_deadline: null,
    });
    ensure(!probe.error && probe.data?.cardSaveVersion === 1, 503, "CARD_SAVE_UNAVAILABLE",
      "서버에서 카드 저장 기능을 확인하지 못해 PC 작성을 중단했습니다.");
  }
  return { workInputVersion: 1, references, ...(draft ? { draft } : {}), ...(cardSaveVersion ? { cardSaveVersion } : {}) };
}

function cardKeys(value: unknown) {
  const requestId = id(value);
  ensure(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(requestId));
  return { requestId, cardId: "pc-card:" + requestId, documentId: "pc-doc:" + requestId };
}

export async function saveLocalCard(tx: WorkStore, body: Data) {
  exact(body, ["requestId", "check", "content", "parent"]);
  const { requestId, cardId, documentId } = cardKeys(body.requestId);
  const content = literal(body.content, 210_000);
  const { ctx, draft } = await verifySelection(tx, body.check);
  ensure(body.parent === undefined || !draft);
  const { board, item } = ctx;
  if (body.parent !== undefined) {
    const parent = exact(body.parent, ["requestId", "documentHash"]);
    const keys = cardKeys(parent.requestId);
    const source = board.cards.find(row => row.id === keys.cardId && !row.archived && !row.asset);
    ensure(source?.document?.id === keys.documentId && await documentHash(source.document) === hashValue(parent.documentHash),
      409, "DOCUMENT_CHANGED", "이어 쓴 원본이 변경되었습니다.");
    const links = await workReferences(tx.db, tx.owner, keys.documentId);
    ensure(links.length === 1 && !links[0].archived && links[0].boardItemId === item.id &&
      links[0].taskId === board.taskId && links[0].cardId === keys.cardId, 403, "INVALID_PARENT", "원래 문서의 연결을 확인해 주세요.");
  }
  ensure(!board.cards.some(card => card.id === cardId || card.document?.id === documentId),
    409, "REVISION_CHANGED", "기존 카드의 저장 상태를 다시 확인해 주세요.");
  const title = Array.from(content.trim().split(/\r?\n/, 1)[0].replace(/^#+\s*/, "").trim() || "새 초안").slice(0, 60).join("");
  const at = new Date().toISOString();
  const updated = addWorkCard(board, { kind: "document", id: cardId, title,
    document: { id: documentId, title, type: "doc", content, createdAt: at, updatedAt: at } });
  ensure(boardFits(updated), 413, "BOARD_TOO_LARGE", "보드 크기 한도를 초과했습니다.");
  tx.writeLocalCard(withBoard(item, updated), cardId, documentId, {
    agentId: ctx.agent.agent_id, agentRevision: ctx.agent.revision, bindingRevision: ctx.binding.revision, policyVersion: POLICY_VERSION,
  });
  return { requestId, cardId, documentId };
}
